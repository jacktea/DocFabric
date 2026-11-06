# 下一会话提示词 — P4-T007（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T007 — 索引重建、事件重试与授权变更**。本提示词在用户授权后执行；一次只完成 `P4-T007` 一项任务，不自动遍历 Phase 4 Backlog（P4-T008 为联合验收，由调度方另行排期），不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 28 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`（顶部 Phase 4 交付段）、`PLAN.md`（Phase 4）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T007 规格](../phase-4/P4-T007.md)、[P4-T002 证据](../evidence/P4-T002.md)（管理投影写入/消费者/重建）、[P4-T004 证据](../evidence/P4-T004.md)（读者投影切换/重建）、[P4-T005 证据](../evidence/P4-T005.md)（查询期 head 绑定）、[P4-T006 证据](../evidence/P4-T006.md)（指标记录与保留边界）、[P4-T006 handoff 消费记录](P4-T006-next-session.md)。
3. **必读口径与实现契约**：[ADR-030](../../adr/ADR-030-search-projection-isolation.md) 全文 + 全部 Addendum（隔离、事件分类、投递、重建单元与入口 gate）；[ADR-005](../../adr/ADR-005-search-projection.md)（可重建投影）；[ADR-031](../../adr/ADR-031-search-metrics.md)（指标不改变查询边界）；`api/events/*`（31 来源 / 40 写操作）。
4. 先现场检查 Git 状态并建立本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T007-audit.mjs   # 新建，见下
```

`P4-T007-audit.mjs` **exit 0 才可开工**；认领后 registry 推进按台账双录惯例如实登记。

### 当前基线（P4-T006 交付后）

- 分支 `codex/phase-4-search`；**HEAD 仍为 `6597103`，P4-T004、P4-T005、P4-T006 三批交付物均按用户限制未 commit**（`git status` 约 90 个条目）。**不要 reset、覆盖或清理这些交付物**。
- 以现场 `git rev-parse HEAD`（当前 `6597103`）为基线新建 `P4-T007-audit.mjs`：把 P4-T004/P4-T005/P4-T006 全部交付/修改文件与本项新增文件加入 owned 集合；对未 commit 的继承交付物按 `P4-T006-audit.mjs` 先例用**当前工作树 sha256 pin** 固定（防本会话误改，而非对基线字节冻结）；registry 只允许 P4-T007 漂移。
- **已知继承偏差（不要在本项静默修复）**：registry 中 P4-T004 仍为 `Planned`（其证据已于 2026-11-06 Done，P4-T004 交付物在位），P4-T005/P4-T006 的依赖行沿用了该值。P4-T007 的 `depends_on` 含 `P4-T004`，开工前必须由调度方确认依赖口径：要么先把 P4-T004 registry 行更正为 Done 并记录修订，要么以 P4-T004 证据/交付物作为依赖成立的依据。不要在未获授权时顺手改别人的 registry 行。
- 固定计数（P4-T006 交付后）：OpenAPI **0.30.0 / 91 操作 / 59 路径**、`api/fixtures` cases **289**、protocol **694**；迁移 **28 份 / 73 表**；事件 **31 来源 / 40 写操作**；读者投影矩阵 17 条。P4-T006 已新增 `search_query_metrics`（best-effort 写入 + 90 天清理命令），不改变查询行为。
- `P4-T006-audit.mjs` 是历史审计：本项交付后按预期漂移只登记、不作门槛、不放宽。若 P4-T007 新增迁移/事件/契约面，所有依赖计数的历史审计都会预期漂移——双录，不回改。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望分支 `codex/phase-4-search`，三批未提交交付物在位。
2. 按上节读规格、契约与前置证据；**不要**用放宽历史审计的方式让任何门槛变绿。
3. 细化 `docs/issues/phase-4/P4-T007.md`（outline→execution）：补齐真实重建入口（`cmd/admin-search-rebuild --project`、`cmd/reader-search-rebuild --site`）、重复投递/重试/死信矩阵、权限撤销与查询期合成、重建与索引陈旧键清理、查询面与指标回归、失败/空/并发场景、逐项验收与命令；同步 registry 后从 Planned 转 Ready。
4. 新建 `P4-T007-audit.mjs`（基线见上），先跑 exit 0 并登记台账，再认领。
5. 实现顺序建议（以细化后的规格为准）：口径/矩阵 ADR（可新建或扩展 ADR-030 Addendum）→ 重建与重试矩阵的真实栈场景 → 权限变化/陈旧索引/重复投递的断言 → 必要时 additive 契约（若新增 HTTP 操作，严格走 openapi→fixture→protocol→语义表→计数→codegen 全链）→ 单元/集成/真实栈证据。
6. 验证与收尾：`pnpm lint` / `test` / `build` / `validate-contracts` / `codegen:check`、四项 smoke、`pnpm core:integration`、`cd backend && go test ./...`，以及真实栈验证；更新 Issue 执行记录、registry、`STATUS.md`、evidence、commands ledger；自审后再标记 Done。

## 已核实的实现事实（避免重复踩坑）

- **现有重建入口**：管理端 `backend/cmd/admin-search-rebuild`（按 `projectId` 全量重算，删除无真源的陈旧键）；读者端 `backend/cmd/reader-search-rebuild --site <siteId>`（按站点重读 DB 当前 head，整 family 收敛）。两者均已真实运行验证，但不是系统性矩阵。
- **Outbox / 收件箱**：`search_projection_inbox` 复用同一表（consumer = `admin-search-projection-v1` / `reader-search-projection-v1`），无 `outbox_events` 外键（claim 事务 `FOR UPDATE` 会与外键自锁）；写入顺序是“索引写入成功 → 收件箱插入 → 事务提交”。重复投递通过幂等收件箱去重；索引写入失败按 Outbox 重试/死信，旧 family 保留。
- **读者切换原子性**：当前 Publication 全部文档一次 add-documents 并 await（单任务原子）；成功后删除其他 family；停用/无 head 删除整站 family。查询期 filter 固定 DB head，陈旧 family 永不可见。Meili 删除必须用 `POST /indexes/<uid>/documents/delete`（`DELETE /documents` 在 v1.55 忽略 filter 并清空索引）。
- **权限**：索引不存 ACL；`permission` 类事件确认但不重索引；撤权在查询期实时生效（P4-T003 有真实栈证明）。P4-T007 不得把 ACL 写回索引或让陈旧索引成为授权来源。
- **索引工装**：Meilisearch 宿主端口必须预分配固定（`--publish 127.0.0.1:<port>:7700`）；Docker stop/start 会重分配 ephemeral 端口；`last` 匹配策略末位 token 可选，判别词放非末位；查询脚本用固定 digest 镜像。
- **指标回归**：P4-T006 明细只在两个查询面的 200 落点写入；重建/重试/撤权不得让拒绝路径产生明细。若 P4-T007 改动搜索 handler，需复跑 `scripts/admin-search-query-core.mjs` 与 `scripts/reader-search-query-core.mjs` 的指标断言。
- **契约登记链**（若新增操作/交换）：`api/openapi.yaml` → `scripts/openapi-contract.mjs`（匿名豁免/PHASE-0 路由清单）→ `api/fixtures/cases.json` 配对用例 → `api/fixtures/protocol.json` 每操作全部 ≥400 status → `scripts/api-protocol.mjs` 语义表 → 两个 contract test 计数 → `scripts/core-integration.mjs` `-run` 白名单 → `pnpm codegen` 再生。浏览器隔离扫描覆盖 apps/packages 全部文件（含测试与注释），引擎指令字面量不可出现。
- **工具链**：根命令需要 Go **1.25.5**；本机默认 PATH 的 `go` 可能是 1.26.x。执行 `pnpm toolchain:check` / `lint` / `test` / `build` / smoke / 真实栈前先 `export PATH=/Users/xiaogang/.go/go1.25.5/bin:$PATH`（或等价 bash -c），否则 toolchain:check 会以版本不符失败。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`。不要新建分支，不要切回其它 phase 分支提交。P4-T004/P4-T005/P4-T006 交付物未 commit；先确认调度方是否要求本地提交，未获授权不要 push/merge/deploy。

## 任务边界（严格）

- 交付：系统性索引重建、重复事件/重试/死信与授权变更矩阵的真实运行证据；供 P4-T008 联合验收使用。
- 不交付：P4-T008 联合验收、FAQ/API/受限站点检索（Phase 5/6/7）、Phase 9 能力；不以 mock/静态原型冒充完成。
- 不破坏已交付的管理端与读者端搜索、两套指标明细与 90 天清理命令。

## 必须保持的产品语义

1. 管理端按 Space 权限检索全部编校态；读者端只查当前 Active Publication；两套索引/查询物理隔离。
2. 拒绝路径零泄露：同形 404、problem 五字段、无标题/片段/高亮/facets/计数；指标拒绝路径零写入。
3. 权限只在查询期解析；陈旧索引永不同意授权；浏览器永不直连引擎，凭证 server-only。
4. 重建不得把 WorkingCopy/候选/未激活内容混入读者索引；重复投递不得产生重复结果。
5. 记录失败不放大为搜索失败；不虚构样例总量。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T007-audit.mjs` exit 0。
- [ ] 重建/重复投递/授权撤回的矩阵有真实运行证据，且与冻结隔离语义一致。
- [ ] 两个查询面与指标无回归；无新泄露面。
- [ ] 全量根命令、smoke、core:integration 与真实栈验证全部通过；未验证项如实登记。
- [ ] 未 push/merge/deploy；未启动 P4-T008 或其他阶段任务。
