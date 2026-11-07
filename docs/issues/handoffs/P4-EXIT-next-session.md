# 下一会话提示词 — P4-EXIT（仅判定门禁，不自动实现）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P4-EXIT — Phase 4 Search 联合退出判定**。本提示词在用户授权后执行；一次只判定 P4-EXIT，不自动启动 Phase 5，不遍历其他阶段 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、契约与 28 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`（顶部 Phase 4 交付段）、`PLAN.md`（Phase 4）、`docs/issues/README.md`、`docs/issues/registry.json`、[GATES.md#p4-exit](../GATES.md#p4-exit)。
2. 读取全部 Phase 4 证据与自审：[P4-T001](../evidence/P4-T001.md)、[P4-T002](../evidence/P4-T002.md)、[P4-T003](../evidence/P4-T003.md)、[P4-T004](../evidence/P4-T004.md)、[P4-T005](../evidence/P4-T005.md)、[P4-T006](../evidence/P4-T006.md)、[P4-T007](../evidence/P4-T007.md)（M1–M14 矩阵）、[P4-T008](../evidence/P4-T008.md)（首个文档闭环联合验收），以及各自 `*-commands.json` / `*-review.md`。
3. **必读口径与实现契约**：[ADR-030](../../adr/ADR-030-search-projection-isolation.md) 全文与全部 Addendum、[ADR-031](../../adr/ADR-031-search-metrics.md)、[ADR-005](../../adr/ADR-005-search-projection.md)、[ADR-016](../../adr/ADR-016-editorial-workflow.md)、[ADR-028](../../adr/ADR-028-site-renderer-ssg.md)；`api/events/*`（31 来源 / 40 写操作）。
4. 先现场检查 Git 状态并建立本项固定基线审计：

```sh
git status --short --branch
git rev-parse HEAD
git log -4 --oneline
node docs/issues/evidence/P4-EXIT-audit.mjs   # 新建，见下
```

`P4-EXIT-audit.mjs` **exit 0 才可开工**；认领后 registry 推进按台账双录惯例如实登记。

## 当前基线（P4-T008 交付后）

- 分支 `codex/phase-4-search`。P4-T004～P4-T008 交付物为**本地工作树/本地提交（不 push）**；开工前以现场 `git rev-parse HEAD` 与 `git log -3 --oneline` 为准，不要 reset/覆盖/清理既有交付与证据。
- P4-T008 交付面：**零生产代码/契约变更**；OpenAPI **0.30.0 / 91 操作 / 59 路径**、`api/fixtures` cases **289**、protocol **694**；迁移 **28 份 / 73 表**；事件 **31 来源 / 40 写操作**；读者投影矩阵 **17 条**。新增 `scripts/search-joint-core.mjs`、`backend/internal/server/zzzzzzzz_search_joint_integration_test.go`、`scripts/core-integration.mjs` Meilisearch 接线与 `P4-T008` 证据。
- 固定审计 `P4-T008-audit.mjs` 以 `285fd79` 为基线；P4-EXIT 交付后它会按预期漂移，**登记、不回改、不放宽**。历史 `P4-T004/T005/T006/T007-audit.mjs` 当前 exit 1 同样是冻结基线漂移，继续双录。
- 工具链：根命令需要 Go **1.25.5**；本机默认 PATH 的 `go` 可能是 1.26.x。执行 `pnpm toolchain:check` / `lint` / `test` / `build` / smoke / 真实栈前先 `export PATH=/Users/xiaogang/.go/go1.25.5/bin:$PATH`。
- Meilisearch 宿主端口必须预分配固定（`--publish 127.0.0.1:<port>:7700`）；Docker stop/start 会重分配 ephemeral 端口，重启后必须重新读取端口。镜像使用 `deploy/compose.yaml` 固定的 digest。
- 浏览器隔离扫描覆盖 `apps/`、`packages/` 全部文件（含测试与注释），引擎指令字面量不可出现；读者部署为独立 origin 静态导出，`searchSite` 是匿名跨源契约（CORS 仅通配匿名 `/public/sites/*` GET/OPTIONS）。

## P4-EXIT 退出标准（逐条判定，不得跳项）

- [ ] **标准 1 — 隔离与零泄露**：管理全状态按权搜索与读者 Active Publication 搜索物理隔离，拒绝路径无标题/计数泄露。必须由真实运行证据支持：两索引/两 Schema/两查询入口、跨投影互拒、权限只在查询期解析、陈旧索引永不授权、拒绝 body 恰五字段。
- [ ] **标准 2 — 真实索引语义**：真实索引在编辑/授权变化/激活/回滚/重建后符合查询范围，中文与适用过滤/分页正确。必须复跑管理/读者查询脚本（含 zh-CN 与 facets/分页/高亮）及重建矩阵。
- [ ] **标准 3 — 首个文档闭环**：创建 → 编辑保存 → 提审批准 → 构建预览 → 激活 → 读者检索联合通过；仅认定首个文档业务闭环，不把 FAQ/API/私有站点/治理冒充完整 V1。

## 开工顺序（新会话）

1. 现场核验：`git status --short --branch`、`git rev-parse HEAD`、`git log -4 --oneline`；期望工作区仅有本项改动或干净。
2. 按上节读规格、契约与前置证据；**不要**用放宽历史审计的方式让任何门槛变绿。
3. 细化 `docs/issues/GATES.md#p4-exit` 的 Evidence Record（outline→实际判定记录），逐条写清现场命令、cwd、退出码、结果与证据路径。
4. 新建 `P4-EXIT-audit.mjs`：以现场 HEAD 为基线，把 P4-T001～P4-T008 已交付文件（含 P4-T008 的脚本/测试/证据）、ADR-030/031、投影 Schema、OpenAPI/fixtures、28 份迁移与其他 Issue/Gate 冻结；只允许 P4-EXIT 自身面与 registry Gate 行漂移。先跑 exit 0 并登记台账，再认领。
5. 现场复跑判定所需命令（不得只引用旧日志）：
   - 根六项：`pnpm toolchain:check`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm validate-contracts`、`pnpm codegen:check`；
   - 四 smoke：`pnpm db:smoke`（28/73）、`pnpm db:constraints`、`pnpm server:smoke`、`pnpm worker:smoke`；
   - `pnpm core:integration`（应有 91 操作全覆盖、事件配对、Publication manifest 校验、`PublishingJoint`/`ReaderSearch`/`SearchMetrics`/`SearchJoint` 运行证据）；
   - `cd backend && go test ./...`；
   - 真实栈：`node scripts/search-joint-core.mjs`（首个文档闭环，含管理/读者双面检索、回滚、权限、重建、浏览器）、`node scripts/admin-search-core.mjs`、`node scripts/reader-search-core.mjs`、`node scripts/admin-search-query-core.mjs`、`node scripts/reader-search-query-core.mjs`（含 zh-CN/facets/分页/高亮/查询期 head 绑定/停用拒绝）。
6. 逐条判定并写 Gate Execution Record：每条标准必须给出“通过/不通过”与可定位证据；未覆盖项如实登记，不写“通过”。自审注明「自审」，不得声称独立审查。
7. 只有三条标准均通过且证据可定位时，才可把 registry P4-EXIT 标 Done / self_review_passed 并更新 `STATUS.md`；完成后只准备 Phase 5 首个 handoff 或说明，**不自动启动** Phase 5。
8. 不 push/merge/deploy；不调用其他外部执行模型。

## 任务边界（严格）

- 交付：P4-EXIT 判定记录、固定审计、命令台账、证据路径、registry/GATES/STATUS 同步；必要时只准备下一阶段提示词。
- 不交付：任何产品实现、契约/迁移/事件变更、Phase 5+ 任务、部署或发布。
- 不破坏 P4-T001～P4-T008 的交付、证据与矩阵断言；不重写与 Gate 判定无关的模块。
- 若发现真实失败：如实记录、定位证据、判定不通过或 Blocked；不得以目录存在、脚本存在或旧日志代替现场复跑。

## 必须保持的产品语义

1. 管理端按 Space 权限检索全部编校态；读者端只查当前 Active Publication；两套索引/查询物理隔离。
2. 拒绝路径零泄露：同形 404、problem 五字段（`code,status,title,traceId,type`）、无标题/片段/高亮/facets/计数；指标拒绝路径零写入。
3. 权限只在查询期解析；陈旧索引永不同意授权；浏览器永不直连引擎，凭证 server-only。
4. 重建不把 WorkingCopy/候选/未激活内容混入读者索引；重复投递不产生重复结果。
5. 构建与激活分离；回滚复用历史成功制品；Locale 默认缺失告警并隐藏、可选显式回退；Audience 不授权。
6. 记录失败不放大为搜索失败；不虚构样例总量。

## 交付前自检清单

- [ ] `node docs/issues/evidence/P4-EXIT-audit.mjs` Ready / In Progress / Review / Done 四态 exit 0。
- [ ] 三条退出标准均有现场复跑证据，逐条明确通过/不通过；未验证项如实登记。
- [ ] 两个查询面、指标、P4-T007 矩阵、P4-T008 首个文档闭环无回归；无新泄露面。
- [ ] 全量根命令、smoke、core:integration、go test 与五个真实栈脚本全部通过；历史审计漂移双录未放宽。
- [ ] registry/GATES/STATUS/台账/自审同步；未 push/merge/deploy；未启动 Phase 5。
