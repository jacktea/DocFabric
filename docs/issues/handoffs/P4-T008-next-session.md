# 下一会话提示词 — P4-T008（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-T008 — 首个文档闭环与搜索联合验收**。本提示词在用户授权后执行；一次只完成 `P4-T008` 一项任务，不自动判定 P4-EXIT（Gate 由调度方另行评审），不遍历其他阶段 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 28 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`（顶部 Phase 4 交付段）、`PLAN.md`（Phase 4）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p4-exit`。
2. 读取本项与全部前置：[P4-T008 规格](../phase-4/P4-T008.md)、[P4-T003 证据](../evidence/P4-T003.md)（管理端搜索 API/页面与权限裁剪）、[P4-T005 证据](../evidence/P4-T005.md)（读者查询/页面/查询期 head 绑定）、[P4-T006 证据](../evidence/P4-T006.md)（指标口径/90 天/零分母）、[P4-T007 证据](../evidence/P4-T007.md)（重建/重复投递/重试死信/授权变更矩阵 M1–M14 与「矩阵未覆盖/未验证项」）、[P4-T007 handoff 消费记录](P4-T007-next-session.md)。
3. **必读口径与实现契约**：[ADR-030](../../adr/ADR-030-search-projection-isolation.md) 全文与全部 Addendum（隔离、事件分类、投递、重建单元、gate、P4-T007 矩阵语义）、[ADR-031](../../adr/ADR-031-search-metrics.md)、[ADR-028](../../adr/ADR-028-site-renderer-ssg.md)（静态读者）、[ADR-016](../../adr/ADR-016-editorial-workflow.md)（编校/发布分离）；`api/events/*`（31 来源 / 40 写操作）。
4. 先现场检查 Git 状态并建立本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-T008-audit.mjs   # 新建，见下
```

`P4-T008-audit.mjs` **exit 0 才可开工**；认领后 registry 推进按台账双录惯例如实登记。

## 当前基线（P4-T007 交付后）

- 分支 `codex/phase-4-search`。P4-T004/P4-T005/P4-T006/P4-T007 的交付物已按用户授权做**本地提交（不 push）**；开工前以现场 `git rev-parse HEAD` 与 `git log -3 --oneline` 为准，不要 reset/覆盖/清理既有提交与证据。
- P4-T007 交付面：无生产代码/契约变更；OpenAPI **0.30.0 / 91 操作 / 59 路径**、`api/fixtures` cases **289**、protocol **694**；迁移 **28 份 / 73 表**；事件 **31 来源 / 40 写操作**；读者投影矩阵 17 条。P4-T008 若新增任何契约/迁移/事件，必须走完整登记链并更新全部计数（见下）。
- 固定审计 `P4-T007-audit.mjs` 以 `6597103` 为基线、对继承交付做工作树 sha256 pin（82 个）与 registry/证据交付断言。P4-T008 交付后它会按预期漂移（新文件/registry 推进），**登记、不回改、不放宽**；历史 `P4-T004/T005/T006-audit.mjs` 当前 exit 1 同样是冻结基线漂移，继续双录。
- **已知继承事实**：P4-T004 registry 行已按调度方口径更正为 `Done / execution / ZCode (deepseek-v4.1-flash) / self_review_passed`；P4-T008 的 `depends_on` 包含 P4-T003/T005/T006/T007，均已 Done。
- 工具链：根命令需要 Go **1.25.5**；本机默认 PATH 的 `go` 可能是 1.26.x。执行 `pnpm toolchain:check` / `lint` / `test` / `build` / smoke / 真实栈前先 `export PATH=/Users/xiaogang/.go/go1.25.5/bin:$PATH`。
- Meilisearch 宿主端口必须预分配固定（`--publish 127.0.0.1:<port>:7700`）；Docker stop/start 会重分配 ephemeral 端口，重启后必须重新读取端口。镜像使用 `deploy/compose.yaml` 固定的 digest。
- 浏览器隔离扫描覆盖 `apps/`、`packages/` 全部文件（含测试与注释），引擎指令字面量不可出现；读者部署为独立 origin 静态导出，`searchSite` 是匿名跨源契约（CORS 仅通配匿名 `/public/sites/*` GET/OPTIONS）。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望工作区仅有本项改动或干净。
2. 按上节读规格、契约与前置证据；**不要**用放宽历史审计的方式让任何门槛变绿。
3. 细化 `docs/issues/phase-4/P4-T008.md`（outline→execution）：补齐真实闭环路径（创建 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 管理端检索 + 读者端检索 → 回滚/失败/权限/重建），逐项场景、命令与验收；明确「仅认定首个文档业务闭环」，FAQ/API/私有站点/治理不冒充完整 V1；同步 registry 后从 Planned 转 Ready。
4. 新建 `P4-T008-audit.mjs`：以现场 HEAD 为基线，把 P4-T004–P4-T007 的已提交交付与其他历史文件冻结，只允许 P4-T008 自身面与 registry 目标行漂移；先跑 exit 0 并登记台账，再认领。
5. 实现建议（以细化后的规格为准，**优先复用已交付能力**）：
   - Go 联合套件：扩展现有 `TestPublishingJointIntegration`（`backend/internal/server/zzzzzz_publishing_joint_integration_test.go`，LIVE_CONTRACT `suite:"publishing-joint"`）或新增并列 `TestSearchJointIntegration`，在真实 PG/RustFS/Worker 下把「编辑批准 → 快照 → 构建 → 激活 → 管理检索 + 读者检索」串成一条叙事，并覆盖失败/回滚/权限/重建。
   - 真实栈闭环：优先复用 `scripts/admin-editor-core.mjs`、`scripts/admin-sites-core.mjs`、`scripts/site-reader-core.mjs`、四个搜索脚本的既有夹具与助手（`publish`/`activate`/`rollback`、`searchSite`、`workerIdle`、Meili 列表/任务断言），必要时新增一个端到端脚本；不得以 mock/静态原型冒充联合运行。
   - 搜索侧复用 P4-T007 矩阵 M1–M14，不重复实现重建/重试/授权路径；闭环只新增跨模块编排与可观测断言。
   - 若新增 HTTP 操作/事件/迁移：`api/openapi.yaml` → `scripts/openapi-contract.mjs`（匿名豁免/PHASE-0 路由清单）→ `api/fixtures/cases.json` 配对用例 → `api/fixtures/protocol.json` 每操作全部 ≥400 status → `scripts/api-protocol.mjs` 语义表 → 两个 contract test 计数 → `scripts/core-integration.mjs` `-run` 白名单 → `pnpm codegen` 再生；同步 ADR/Schema/manifest 与全部计数。
6. 验证与收尾：`pnpm toolchain:check` / `lint` / `test` / `build` / `validate-contracts` / `codegen:check`、四项 smoke（`db:smoke`/`db:constraints`/`server:smoke`/`worker:smoke`）、`pnpm core:integration`、`cd backend && go test ./...`、四个搜索真实栈脚本回归、本项联合脚本；更新 Issue 执行记录、registry、`STATUS.md`、evidence、commands ledger；自审后再标记 Done。
7. 只准备 P4-EXIT handoff 或说明；**不要**自行判定 Gate Done。P4-T008 Done 不自动等于 P4-EXIT 放行。

## 任务边界（严格）

- 交付：真实数据库/存储/索引联合运行证据、首个文档业务闭环（创建/编辑/提审批准/构建预览/激活/读者检索）、失败/回滚/权限/重建场景记录。
- 不交付：FAQ/API/受限站点检索（Phase 5/6/7）、治理、Phase 9 能力、完整 V1；不把 mock、静态原型或计划命令冒充结果。
- 不破坏已交付的管理端/读者端搜索、两套指标明细与 90 天清理命令、P4-T007 矩阵断言；不重写与闭环无关的模块。
- 未获授权不 push/merge/deploy；不启动其他阶段任务。

## 必须保持的产品语义

1. 管理端按 Space 权限检索全部编校态；读者端只查当前 Active Publication；两套索引/查询物理隔离。
2. 拒绝路径零泄露：同形 404、problem 五字段、无标题/片段/高亮/facets/计数；指标拒绝路径零写入。
3. 权限只在查询期解析；陈旧索引永不同意授权；浏览器永不直连引擎，凭证 server-only。
4. 重建不把 WorkingCopy/候选/未激活内容混入读者索引；重复投递不产生重复结果。
5. 构建与激活分离；回滚复用历史成功制品；Locale 默认缺失告警并隐藏、可选显式回退；Audience 不授权。
6. 记录失败不放大为搜索失败；不虚构样例总量。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-T008-audit.mjs` exit 0（Ready / In Progress / Review / Done 四态）。
- [ ] 联合运行证据覆盖闭环全路径与失败/回滚/权限/重建，且与冻结隔离语义一致。
- [ ] 两个查询面、指标、P4-T007 矩阵无回归；无新泄露面。
- [ ] 全量根命令、smoke、core:integration 与真实栈验证全部通过；未验证项如实登记。
- [ ] 未 push/merge/deploy；未启动 P4-EXIT 判定或其他阶段任务。
