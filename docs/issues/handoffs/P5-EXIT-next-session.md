# 下一会话提示词 — P5-EXIT（仅准备，不自动执行）

在 `/Users/xiaogang/github/jacktea/DocFabric` 只执行 **P5-EXIT — Phase 5 FAQ 联合退出判定**。本提示词在用户授权后执行；一次只完成 Gate 判定，不自动遍历后续 Phase 或 Backlog，不推送、合并或部署，不调用其他外部执行模型。保护全部已有提交、历史证据、正式契约与 31 份数据库迁移。

## 必须读取与当前基线

1. 读取 `AGENTS.md`、`README.md`、`STATUS.md`、`PLAN.md`（Phase 5 验收）、`docs/issues/README.md`、`docs/issues/registry.json`、`docs/issues/GATES.md#p5-exit`。
2. 读取 Phase 5 全部 5 个 Issue 与证据：`docs/issues/phase-5/P5-T001..T005.md`、`docs/issues/evidence/P5-T001..T005.md`、各自 `-review.md` / `-commands.json`、`docs/issues/evidence/logs/P5-T00*/`。确认 registry 5/5 Done；P5-T005 交付为**未提交工作树**（基线 `e9c1193`），Gate 判定不得 reset/覆盖。
3. 读取设计基线：`docs/design/decisions.md#2026-10-17-人工评审确认与设计基线冻结approved`、`docs/design/REVIEW-INDEX.md`、`docs/design/STATE-ACCEPTANCE-MATRIX.md`；FAQ 管理 `ada5d4798422499096023a1174c57049`、FAQ 阅读 `49c986deee8e4cf38618b3d296a18fe9`、站内搜索 `814def0976a1498d853548dcf39cbefb`。
4. 读取正式契约与架构：`api/openapi.yaml`（**0.35.0 / 109 操作 / 70 路径**）、`api/PROTOCOL.md`（P5-T001..T005 节）、`api/fixtures/cases.json`（**348**）与 `protocol.json`（**833**）、`api/events/change.schema.json`（**38 来源 / 49 写操作**）、`backend/migrations/manifest.json`（**31 迁移 / 85 表 / 38 触发器**）、`packages/publication-schema/`（Publication V1 与 FAQ payload V1）、`packages/search-projection-schema/`（manifest、四份 Schema、矩阵 29）。
5. 读取关键 ADR：ADR-021/022/026/027/029（发布链路）、ADR-030 与 2026-11-07 Addendum（搜索隔离与 FAQ 文档类型）、ADR-031（指标）、ADR-032/033/034（FAQ 编辑/分类/发布）。现场检查 Git 并固定开工 HEAD：

```sh
git status --short --branch
git rev-parse HEAD
git log -3 --oneline
```

## 分支

继续使用 Phase 5 共享分支 `codex/phase-5-faq`（P5-T004/P5-T005 交付为未提交工作树）。如需先提交/固定 sha256，须按用户授权执行；不从 main 或 Phase 4 分支重开线；不 push。

## 判定目标（不得扩大）

按 `docs/issues/GATES.md#p5-exit` 的三条退出标准逐项判定，只做**只读复核 + 现场复跑 + 证据登记**：

1. Project FAQ 的普通分类/未分类、编辑保存/精确编校和文档引用通过。
2. FAQ 独立来源发布、分类页与搜索属于同一 Publication；管理/读者隔离。
3. 旧 Publication 与草稿隔离，FAQ 扩展不破坏文档闭环。

Gate 判定不是新功能 Issue：若复跑暴露真实缺陷，先登记具体文件/命令/退出码并评估是否属于已 Done Issue 的回归；不在 Gate 内顺手修产品行为（须用户决定开新 Issue 或回归处置）。固定 Gate 审计脚本（如 `P5-EXIT-audit.mjs`）须以 P5-T005 关闭点为基线，白名单只覆盖 Gate 自身文档面。

## 现场复跑（全部以实际退出码登记）

```sh
pnpm toolchain:check
pnpm lint
pnpm test
pnpm build
pnpm validate-contracts
pnpm codegen:check
PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm db:smoke
PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm db:constraints
PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm server:smoke
PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm worker:smoke
PATH=$HOME/.go/go1.25.5/bin:$PATH pnpm core:integration
PATH=$HOME/.go/go1.25.5/bin:$PATH go test ./...
node scripts/search-projection-contract.mjs
node scripts/faq-payload-contract.mjs
node scripts/faq-publication-core.mjs
node scripts/faq-search-browser.mjs
node scripts/faq-management-core.mjs（如环境/授权允许；否则如实记未验证）
```

判定要求：

- 逐条把 Gate 退出标准映射到**真实运行**证据，不复用 mock/fixture 通过；UI 证据须含加载/空/错/鉴权、冲突、键盘与 768px。
- 必须实际复验：FAQ 分类/未分类与编辑精确修订/文档引用；FAQ 独立来源快照/构建/激活/读者分类页与搜索同一 Publication；管理 WorkingCopy/未批准命中 vs 读者 0；激活/回滚/停用后搜索与页面随 head 切换；旧 snapshot/payload/artifact 字节不变；文档搜索闭环不回归；三套计数（响应/操作/事件）与投影矩阵一致。
- 历史证据上界：P5-T004 的 `P5-T004-*` 截图与报告不得被 P5-T005 覆盖；P5-T005 只写自己的 `P5-T005-*`。
- 引擎故障/停用/受限/无 head 的拒绝形态必须与既有 404/503 同形，拒绝路径零标题/计数/片段。

## 证据与登记

- 新建 `docs/issues/evidence/P5-EXIT.md`、`P5-EXIT-commands.json`、`P5-EXIT-audit.mjs`（如需）与 `logs/P5-EXIT/`；异步命令独立日志、台账加锁、失败日志保留并如实登记 exit code。
- Gate 判定后：更新 `GATES.md#p5-exit` 的 Evidence Record（三条标准 Pass/Fail 与证据链接）、`registry.json` 中 Gate 行、`STATUS.md` 顶段；`TRACEABILITY.md` 仅在覆盖关系变化时同步。
- Review 写明自审或独立审查；无第二执行者时注明“自审”。不把 Gate Done 说成部署/发布完成。

## 已知基线风险

- 8080 本机后端可能占用：沿用既有授权 recipe（SIGTERM → 复跑 → PGPORT=15432 复启，前后 `/healthz`=200 与未认证 401 一致）；不重启用户后端除非已有授权。
- Docker/Meili 宿主端口在 stop/start 后可能重分配（P4-T004 教训）；真实栈脚本用动态端口或 pause/unpause。
- Meili `DELETE /documents` 带 filter body 会忽略 filter（P4-T004）——统一 `POST /documents/delete`；`last` 匹配策略末位 token 可选会导致假阳性（P4-T005/T008）——用不共享 token 的查询。
- P5-T005 的完整集成与真实栈依赖 Meili；`faq-publication-core.mjs` 会启动 PG/RustFS/Meili/Chrome，耗时较长，不因超时判过。
- 历史审计脚本（`P4-T004..T008-audit.mjs` 等）在当前基线可能 exit 1 属冻结基线漂移；如实双录，不放宽。
- P5-T004/P5-T005 交付物未 commit；Gate 判定前后不得 reset/清理工作树。

## Gate 之后的边界

- 判定通过后只汇报 Phase 6（Developer Portal / OpenAPI）候选与下一份交接提示词；不自动启动 Phase 6，不 push/merge/deploy。
- 判定不通过：登记失败标准、证据与阻塞原因，保持 Gate 未 Done；由用户决定回归处置或调度。
