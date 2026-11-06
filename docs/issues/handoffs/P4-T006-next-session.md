# 下一会话提示词 — P4-T006（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T006 — 基础搜索指标**。本提示词在用户授权后执行；一次只完成 `P4-T006` 一项任务，不自动遍历 Phase 4 Backlog（P4-T007 同样已解锁，由调度方二选一或排期，不因本提示词默认执行），不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 27 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`（顶部两条 Phase 4 交付段）、`PLAN.md`（Phase 4 与冻结规则 10）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与前置：[P4-T006 规格](../phase-4/P4-T006.md)、[P4-T005 证据](../evidence/P4-T005.md)/[台账](../evidence/P4-T005-commands.json)/[自审](../evidence/P4-T005-review.md)、[P4-T003 证据](../evidence/P4-T003.md)（管理查询的权限裁剪与零结果语义）、[P4-T005 handoff 消费记录](P4-T005-next-session.md)。
3. **必读口径与实现契约**：
   - [最终冻结决定](../../design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved) 规则 10 全文：PV 按页面加载计、UV 按匿名会话/用户日去重；**无结果率 = 返回 0 条结果的检索次数 / 总检索次数**；文档有帮助率 = 有帮助投票 / 总投票数；**V1 原始明细保留 90 天，按日聚合指标长期保留**。
   - [ADR-030](../../adr/ADR-030-search-projection-isolation.md) 全文 + Follow-ups：P4-T006 定义指标口径（零结果率、PV/UV、90 天明细、日聚合），**完整统计系统属 Phase 8，不提前实现**。
   - 两个已交付查询面是指标的唯二来源：管理端 `searchProject`（[P4-T003](../../evidence/P4-T003.md)，含权限裁剪/拒绝路径零计数）与读者端 `searchSite`（[P4-T005](../../evidence/P4-T005.md)，匿名 + 查询期 head 绑定）。
   - [ADR-029](../../adr/ADR-029-site-deactivation-archive-reader.md)（如涉及读者事件保留）与 `api/events/*`（31 来源 / 40 写操作，若指标需要新事件必须 additive 登记）。
4. 先现场检查 Git 状态并建立本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T006-audit.mjs   # 新建，见下节
```

`P4-T006-audit.mjs` **exit 0 才可开工**；认领后 registry 推进按台账双录惯例如实登记。

### 2026-11-06 基线更新（P4-T005 交付后）

- 分支 `codex/phase-4-search`；**HEAD 仍为 `6597103`，P4-T004 与 P4-T005 两批交付物均按用户限制未 commit**（`git status` 约 66 个条目：`backend/internal/core/reader_search.go`、`backend/internal/server/{server.go,zzzzzzz_reader_search_integration_test.go}`、`backend/internal/search/*`、`apps/site-renderer` 读者搜索页/头/样式/测试、`api/openapi.yaml`+fixtures、`scripts/reader-search-{core,query-core}.mjs`、契约/证据/截图等）。**不要 reset、覆盖或清理这些交付物**。
- 以现场 `git rev-parse HEAD`（当前 `6597103`）为基线新建 `P4-T006-audit.mjs`：把 P4-T004+P4-T005 全部交付/修改文件与本项新增文件加入 owned 集合；对未 commit 的继承交付物按 P4-T005-audit 先例用**当前工作树 sha256 pin** 固定（防本会话误改，而非对基线字节冻结）；registry 只允许 P4-T006 漂移；27 份迁移；OpenAPI **0.30.0 / 91 操作 / 59 路径**、cases 289、protocol 694；读者投影 Schema 与 17 条矩阵逐字节不变；`P4-T004-audit.mjs` 与 `P4-T005-audit.mjs` 为历史审计，在本基线/本项交付后按预期失败只登记、不作门槛、不放宽。若调度方决定先把两批交付 commit，则改用提交后的 tip 为基线重写 pin/清单。
- 本项若新增迁移/事件/契约面，`P4-T005-audit.mjs` 的冻结面会按预期漂移——只双录，不回改。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望分支 `codex/phase-4-search`，两批未提交交付物在位。
2. 按上节读规格、口径与前置证据；**不要**用放宽历史审计的方式让任何门槛变绿。
3. 细化 `docs/issues/phase-4/P4-T006.md`（outline→execution）：明确指标记录的载体与边界——真实检索/零结果计数落在哪个查询面（`searchProject`/`searchSite`）、记录介质（新表/新事件，迁移数随之变化的理由）、零分母语义（总检索为 0 时无结果率**不计算**而非 0%）、90 天明细/日聚合长期保留的口径与不实现边界、逐项验收、失败/空/加载/错误状态（如适用 UI）、命令；同步 registry 后从 Planned 转 Ready。
4. 新建 `P4-T006-audit.mjs`（基线见上），先跑 exit 0 并登记台账，再认领。
5. 实现顺序建议：口径 ADR（可新建或扩展 ADR-030 Addendum）→ 记录载体 additive 契约（如需）→ 两个查询 handler 的计数埋点（拒绝路径**不计数进无结果率分母的语义必须显式定案**）→ 单元/契约测试 → 真实栈脚本与证据。
6. 验证与收尾：`pnpm lint` / `test` / `build` / `validate-contracts` / `codegen:check`、四项 smoke、`pnpm core:integration`、`go test ./...`，以及真实栈验证与浏览器验收（如涉及 UI）；更新 Issue 执行记录、registry、`STATUS.md`、evidence、commands ledger；自审后再标记 Done。

## 已核实的实现事实（避免重复踩坑）

- 两个查询面的真实形态：`searchProject`（`backend/internal/core/search.go`，认证 + 查询期权限裁剪）与 `searchSite`（`backend/internal/core/reader_search.go`，匿名 + `LoadServingPublication` gate + filter 绑定 DB head）。计数埋点必须放在查询真实执行后的诚实位置：引擎 503 / 拒绝 404 是否计入分母需要显式定案并写进 ADR（无结果率分母的"总检索次数"语义）。
- 冻结口径只定义了比率与保留期，**没有**定义记录介质与字段集——这是 P4-T006 的细化职责；不要虚构 PV/UV（页面加载与匿名会话去重属读者渲染面 + Phase 8 聚合，本项不做伪数据）。
- 有帮助投票属 Phase 8（读者页反馈当前是「Phase 8 开放」诚实占位），P4-T006 不实现投票，只可在口径 ADR 中记录公式承接。
- 读者搜索页（`apps/site-renderer/src/pages/search.astro`）的「热门搜索」区在 P4-T005 因依赖指标**未渲染**（偏差已登记）；若 T006 交付了可用的真实计数查询，是否补该区属本项细化决策——但浏览器禁直连引擎、只经 Core 网关（server 对匿名 `/public/sites/*` GET/OPTIONS 已带通配 ACAO，认证操作永不携带）不可违背。
- OpenAPI/事件当前为 **0.30.0 / 91 操作 / 59 路径 / 31 来源 / 40 写操作**；迁移 **27 份 / 71 表**。指标记录若需新表（明细 90 天），迁移数会变——所有依赖此计数的固定审计（含 `P4-T005-audit.mjs`）会预期漂移，双录即可。
- 记录检索明细不得泄露：读者侧 query 文本是否可入明细（含敏感词风险）、管理侧是否按 Project 归属隔离，必须在细化时定案；拒绝路径已零泄露（404 body 恰五字段），指标不能反向泄露「某站点存在/被查过」的信号给匿名调用方。
- `searchSite` 是匿名操作：计数写入不得引入任何认证要求或改变 200/404/503 响应面；埋点失败不得把搜索变成 5xx（诚实降级的语义要在 ADR 定案）。
- 测试脚本基建可复用：`scripts/reader-search-query-core.mjs`（真实栈 + 浏览器旅程 + 固定 Meili 宿主端口模式）与 `scripts/admin-search-query-core.mjs`；Meili `last` 匹配策略末位 token 可选（判别词放非末位）；Docker `--publish` 宿主端口 stop/start 重分配（预分配固定端口）；playwright `waitForFunction` 页面上下文不能闭包 Node 变量。
- 契约 additive 登记链（若新增操作/交换）：openapi.yaml → openapi-contract.mjs（匿名豁免/PHASE-0 路由清单）→ cases.json 配对用例 → protocol.json 每操作全部 ≥400 status → api-protocol.mjs 语义表 → 两个 contract test 计数 → core-integration `-run` 白名单 → `pnpm codegen` 再生。浏览器隔离扫描覆盖 apps/packages 全部文件（含测试与注释），引擎指令字面量不可出现。

## 分支

沿用 Phase 4 共享分支 `codex/phase-4-search`。不要新建分支，不要切回其它 phase 分支提交。P4-T004/P4-T005 交付物未 commit；先确认调度方是否要求本地提交，未获授权不要 push/merge/deploy。

## 任务边界（严格）

- 交付：真实检索与零结果计数的记录能力 + 冻结口径的正式承接（ADR/契约）；供 Phase 8 Analytics 使用。
- 不交付：统计分析系统/聚合实现/看板 UI（Phase 8，原型 `c8dd944262a444de981417010176c182` 为 Phase 8/访问分析面，本项不以静态原型冒充完成）、有帮助投票（Phase 8）、Phase 9 能力。
- 不破坏已交付的管理端与读者端搜索（查询行为、响应面、CORS 面、head 绑定语义）。

## 必须保持的产品语义

1. 冻结规则 10 的比率与保留期逐字承接，零分母显式（不计算 ≠ 0%），不虚构样例总量。
2. 管理端按 Space 权限检索全部编校态；读者端只查当前 Active Publication——指标不得让任一侧越过其查询边界。
3. 拒绝路径零泄露不回退：404 同形、五字段、无计数；指标记录不得产生新的匿名可观测信号。
4. 浏览器端不得直接访问搜索引擎；索引凭证 server-only。
5. 记录失败不放大为搜索失败；不做伪数据声称完成。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T006-audit.mjs` exit 0。
- [ ] 无结果率口径与零分母语义有正式承接且测试实证；明细保留期与聚合边界如实登记（实现留 Phase 8 的部分不声称完成）。
- [ ] 两个查询面行为无回归（管理端权限裁剪/零泄露、读者端 head 绑定/同形 404/CORS）。
- [ ] 全量根命令、smoke、core:integration 与真实栈验证全部通过；未验证项如实登记。
- [ ] 未 push/merge/deploy；未启动 P4-T007/T008 或其他任务。
