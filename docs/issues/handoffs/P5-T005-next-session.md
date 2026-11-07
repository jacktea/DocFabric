# 下一会话提示词 — P5-T005（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-T005 — FAQ 搜索与端到端验收**。本提示词在用户授权后执行；一次只完成 `P5-T005` 一项任务，不自动遍历 Phase 5 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、正式契约与 31 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 5）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p5-exit`。
2. 读取 `docs/issues/phase-5/README.md`、`docs/issues/phase-5/P5-T005.md`（当前 Planned / outline / owner null，须先按 Refinement 补齐 execution，经复核后才可从 Planned 转 Ready）、`docs/issues/DEPENDENCIES.md`、`docs/issues/TRACEABILITY.md`（FAQ 搜索/隔离相关行）。
3. 读取 P5-T004 交付与边界：[证据](../evidence/P5-T004.md)、[自审](../evidence/P5-T004-review.md)、[台账](../evidence/P5-T004-commands.json)、`docs/issues/phase-5/P5-T004.md` Execution Record、[ADR-034](../../adr/ADR-034-faq-publication-sources-and-reader.md)。确认：FAQ 分类来源、Publication V1 `faqs[]`/`hiddenFaq`/固定 payload、Worker/激活/回滚/匿名读取、FAQ index/detail（opaque route/filter key）、en/fr 回退、分类过滤计数一致、旧 Publication 冻结；FAQ 搜索与 `<mark>` 未交付。
4. 读取 P5-T001/T002/T003 证据与 ADR-032/033；P4 搜索链路：`docs/issues/phase-4/P4-T001..T008.md`、`docs/issues/evidence/P4-EXIT.md`、`docs/adr/ADR-030-search-projection-isolation.md`、`packages/search-projection-schema/`（`manifest.json`、admin/reader schema、fixtures）、`backend/internal/search/`、`backend/internal/worker/search_projection.go`、`backend/internal/worker/reader_projection.go`、`backend/internal/core/search.go`、`reader_search.go`、`search_metrics.go`、`packages/publication-schema/faq-payload.schema.json`。
5. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；关联原型 FAQ 管理 `ada5d4798422499096023a1174c57049`、FAQ 阅读 `49c986deee8e4cf38618b3d296a18fe9`、站内搜索 `814def0976a1498d853548dcf39cbefb`（原型 Stitch Shell、内部 ID、`已索引` 文案按冻结修正处理）。
6. 读取正式契约与架构：`api/openapi.yaml`（**0.34.0 / 109 操作 / 70 路径**）、`api/PROTOCOL.md`（FAQ editorial/categories/publication + Search 节）、`api/fixtures/cases.json`（**343**）与 `protocol.json`（**833**）、`api/events/change.schema.json`（**38 来源 / 49 写操作**）、`backend/migrations/manifest.json`（**31 迁移 / 85 表 / 38 触发器**）、`packages/publication-schema/schema.json`（V1 冻结）与 `faq-payload.schema.json`（FAQ payload V1）。现场检查 Git 状态并固定开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
```

## 分支

继续使用 Phase 5 共享分支 `codex/phase-5-faq`（P5-T004 交付为**未提交工作树**，开工基线 `e9c1193`；如需先提交/固定 sha256，须按用户授权执行，未 push）。不从 main 或 Phase 4 分支重新开线；不在其他阶段分支上提交。

## 任务边界

- 本项交付 **FAQ 管理全状态检索 + 读者精确 Active Publication 检索 + 端到端联合验收**：FAQ 进入既有物理隔离的两套投影/查询，不共享索引、查询、权限或计数；管理端按 Space/Project 权限检索全部编校状态（Draft/In Review/Approved/Archived，含 WorkingCopy/未批准内容），读者只检索当前 Site 的 Active Publication（精确 FAQ Revision、同 Publication 分类页/计数），禁止无权限标题/计数/片段泄露。
- 管理端 FAQ 搜索消费既有 admin 投影（`docfabric_admin_v1` / `adm:` 键空间）additive 扩展；读者 FAQ 搜索消费既有 reader 投影（`docfabric_reader_v1` / `rdr:`）additive 扩展。**不得新增第二套搜索引擎/索引**；不得让读者查询回源 Core 或读 WorkingCopy/Build 候选。
- 分类与搜索同一 Publication：读者 FAQ 搜索结果、分类过滤计数、FAQ index/detail 必须来自同一激活 head/manifest；`<mark>` 仅还原引擎固定标记对，先全转义。FAQ 搜索页沿用选定搜索原型与冻结修正；FAQ/文档/API 类型筛选 V1 行为按设计裁决。
- 发布隔离：旧 Publication/历史制品不随 FAQ 编辑/批准/索引改变；候选构建/预览零读者索引写入；索引切换/回滚沿用 P4-T004 head 绑定与原子 family 语义；停用/无 head/受限模式同形 404；引擎故障诚实 503。
- 指标：沿用 ADR-031 零结果率/明细 90 天口径；FAQ 搜索行与文档搜索行同一明细/分母规则，不新增展示看板（Phase 8）。
- 归档边界：归档 Project/FAQ Locale/分类冻结新索引候选；既有 Publication 保留；归档/未批准 FAQ 不进读者索引。
- 不实现 Phase 6 API 检索、Phase 7 受限站点运行时、Phase 8 聚合/看板/PV-UV/有帮助投票、分类 ACL/Primary。
- 完成 FAQ 分类/编辑/发布/搜索联调，并为 P5-EXIT 准备（判定不在本项自动执行）。

## 实现要点（进入 execution 细化时以正式契约为准）

- 契约先行裁决：admin/reader 投影 Schema 是否需要 additive FAQ 文档类型；是否需要新事件/新 operation；`searchSite` 的 `kind` 是否从 document-only 扩为 document+faq（additive enum），还是新增独立 FAQ 查询入口；必须先写 ADR 草案/修订 ADR-030 再动 OpenAPI/投影 Schema/fixtures。
- 索引写入：FAQ 事件目前对两套投影显式 `irrelevant`；本项需在 worker 消费链 additive 接线（发布激活/回滚/停用驱动 reader family；FAQ 编校事件按权限驱动 admin 文档）。文档键空间与 FAQ 键空间不得碰撞；重建命令覆盖 FAQ（`admin-search-rebuild` / `reader-search-rebuild`）并幂等（第二次 `deleted=0`）。
- 查询期 head 绑定：读者 FAQ 查询必须每请求读 DB 当前 serving head（`serving_state='serving'` + `current_publication_id` + 成功 build 属于该 Publication + 同 Site），Meili filter 固定 `siteId`+DB head publicationId；绝不信任索引字段。管理端 FAQ 查询按当前 Space/Project 授权裁剪标题/计数/片段。
- 分类计数与搜索共用：读者 FAQ 搜索 facets/分类过滤计数来自同一激活 manifest 的 `faqs[]`（payload 内 Publication 选中分类），不是管理端 `listFaqs` 摘要；两套计数物理隔离。
- UI：FAQ 管理列表搜索/筛选接入 admin 查询；读者 `/search` 的 FAQ 类型从“未接入”改为真实结果（文档/FAQ 混合分页、facets、`<mark>`、空/错误/加载/离线态、键盘、768px）；FAQ index 分类过滤与搜索入口一致。
- 真实栈：扩展 `scripts/faq-management-core.mjs` / `scripts/faq-publication-core.mjs` 或新增一次性脚本，覆盖管理 WorkingCopy/未批准命中 vs 读者 0、激活/回滚/停用、分类计数、`<mark>`、503、权限撤回。

## 验证要求

- `pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check`；Go PATH 用显式 `PATH=$HOME/.go/go1.25.5/bin:$PATH`。
- 四 smoke；`core:integration` 全量（新增 FAQ 搜索联合断言按 runner 白名单追加在旧计数断言之后）；`go test ./...`。
- 若契约变更：additive 规则、fixture 追加、codegen 与计数更新（当前基线：cases 343 / protocol 833 / 迁移 31 / 表 85 / 事件 38 来源 49 写操作）。
- 异步命令持久独立日志（`docs/issues/evidence/logs/P5-T005/`），台账加锁；失败日志保留、如实登记 exit code。
- 完成后更新 Issue Execution Record、`registry.json` 与 `STATUS.md`；实现后先 Review，自审通过才 Done（无第二执行者时注明“自审”）；准备 P5-EXIT 交接提示词，不自动开始。

## 已知基线风险

- 搜索投影 Schema/矩阵当前 17 条（9 admin / 8 reader）与 fixtures 逐项断言；FAQ additive 必须保持历史条目字节合法，并同步矩阵/计数。
- Meilisearch `DELETE /documents` 带 filter body 会忽略 filter（P4-T004 教训）——统一用 `POST /documents/delete`；`last` 匹配策略末位 token 可选会导致回滚/切换假阳性（P4-T005/P4-T008 教训）——用不共享 token 的查询。
- `search-joint-core.mjs` / `reader-search-query-core.mjs` 依赖固定宿主端口/Meili/Docker；沿用既有授权 recipe，前后 `/healthz`=200 与未认证 401 一致；8080 本机后端不要复用/重启，除非沿用 P5-T003 授权 recipe。
- P5-T004 的 reader route 为 opaque slug、分类过滤键为不透明值；搜索 result `route` 必须来自 manifest FAQ entry，不得自行拼 `faqId` 或暴露内部 ID。
- FAQ payload 内 `categories` 是 Publication 选中分类；读者 facets 不得从管理端分类/成员关系推导。
- P5-T004 交付物未 commit；开工前按用户授权先做本地提交或固定 sha256 pin，不得 reset/覆盖。
