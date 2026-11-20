# P3-T029 · 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T029：部署编排收口（renderer 容器镜像、Go 二进制镜像、compose `apps` profile 与凭证文档）**。本项当前为 `Planned`，需用户单独授权后 `Planned → Ready → In Progress` 并登记 Owner/基线；`P3-T028` 已 Done，本会话不重做管理端嵌入。

## 开工前核对

1. `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`，HEAD `c4381b9`（或其后本地提交）。工作树应干净；如含其他任务在途改动，一律保留，不 reset、不覆盖、不清理。契约基线 OpenAPI `0.74.0` / 189 操作 / 598 cases / 1334 protocol cases / 迁移 `0054`（54 迁移 / 130 表），本任务预期**零契约变更**。
2. 确认 `registry.json` 中 `P3-T029` 为 Planned / 依赖 `P3-T028`（Done）与 `P3-T025`（Done）；无阻塞。
3. 核对 [P3-T029](../phase-3/P3-T029.md) 的 Scope/Non-goals/Acceptance；与代码现状冲突时记录冲突点并暂停受影响部分报告，不自行改口径。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-E07`/`P3-T029` 条目 → [P3-T029](../phase-3/P3-T029.md) → [Phase 3 README P3-E07](../phase-3/README.md#p3-e07) → [ADR-054](../../adr/ADR-054-console-embedding-and-deployment-packaging.md)（§Decision 2/3 + 否决记录）→ [部署打包 Spec §3/§4](../../design/deployment-packaging-spec.md) → [实施计划](../../plans/deployment-packaging-plan.md)。P3-T028 的[证据](../evidence/P3-T028.md)只读相关结论（`/admin` 已内嵌、`console:embed` 用法、Origin 规则）。

## 实现范围（预期零契约变更）

1. `apps/site-renderer` 容器镜像：多阶段构建（依赖安装 + `pnpm build` → 运行层非 root `node dist/server/entry.mjs`），`HOST=0.0.0.0`、`PORT` 可注入，镜像内 Node 版本与仓库 pin 一致；不改变 renderer 四种运行模式与 ADR-007 隔离边界。
2. `backend` 两个 Go 二进制的镜像定义（或同一构建上下文的两个 target）：多阶段 `go build`、静态编译产物；`docfabric-server` 镜像需包含内嵌 `/admin` 产物（复用 `pnpm console:embed`，注意 build 上下文与 `apps/admin-web/dist` 生成顺序）。
3. `deploy/compose.yaml` 增补可选 `apps` profile：`server` / `worker` / `renderer` 三服务 + 健康检查（server `/readyz`、renderer `/_healthz`、worker 日志就绪），与既有 PostgreSQL / Meilisearch / RustFS 同网互联；env 对齐根 `.env` 与 `deploy/.env.example` 口径。
4. 部署文档：根 README 增补「生产/自托管部署」章节（拓扑 A/B 实操、`DOCFABRIC_RENDERER_SECRET` 生成口径 `openssl rand -hex 32`、生产默认 `DOCFABRIC_RENDERER_ALLOW_LOOPBACK=false`、`DOCFABRIC_RENDERER_PUBLIC_URL` 与浏览器 Host 一致性）；`deploy/README.md` 同步，不得把计划中命令写成已存在。
5. （可选，实现期决定）`docfabric-server gen-secret` 子命令：输出 16..256 约束随机密钥到 stdout，不落盘、不进日志。

## 明确不做

- 不引入 Kubernetes / Helm / CI 发布流水线；不做 HTTPS 终止与证书管理。
- 不实现密钥在线轮换（双密钥过渡窗为远期候选）；不实现任何密钥界面/维护页（ADR-054 否决记录）。
- 不改变 renderer 的四种运行模式、不 Go 化、不把静态导出升为默认。
- 不改 OpenAPI / 迁移 / 事件契约；发现必须的契约扩展先停下申报。
- 不 push、不合并、不部署。

## 验证（定向执行）

- Go 固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`；`pnpm --dir backend test` 不存在，用 `go test` 定向。
- 容器拓扑联合验收：`docker compose -f deploy/compose.yaml --profile apps up -d --wait` 一条命令拉起六服务且全部 healthy（记录实际镜像 tag/digest 与退出码；本机不支持时如实记未验证）。
- 容器内真实闭环：浏览器 `http://<server>/admin/` 登录 → 建站 → 配置来源 → 构建激活 → 「访问真实站点」打开 renderer 入口；激活/回滚不重启容器 2～5 秒生效；受限站点 401 登录、`no-store, private` + `Vary`、撤权后通用 403；`ALLOW_LOOPBACK=false` 下 SSRF 守卫正例。
- 非容器回归：既有 `core:integration`、`pnpm lint`、`validate-contracts`、`codegen:check` 以及 `scripts/admin-console-browser.mjs`（P3-T028 管理端嵌入闭环）保持通过。
- 证据：`docs/issues/evidence/P3-T029.md`（命令/cwd/退出码、截图本地留存、未验证项如实登记），日志 `docs/issues/evidence/logs/P3-T029/`；截图目录 `docs/issues/evidence/screenshots/P3-T029/`（不入库）。

## 交付与状态同步

1. 完成实现先标 `Review`；自审（注明「自审，非独立审查」）复核范围、差异、验证证据与依赖后标 `Done`。
2. 同步：`P3-T029.md` Execution Record → `registry.json`（status/baseline/candidate/review/evidence/updated_at）→ [Phase 3 README](../phase-3/README.md) P3-E07 段一句话 → [DEPENDENCIES](../DEPENDENCIES.md) → `STATUS.md` 仅快照章节；evidence 归档不写 STATUS。批次两项均完成后回填 [Spec §5](../../design/deployment-packaging-spec.md) 与 [ADR-054](../../adr/ADR-054-console-embedding-and-deployment-packaging.md) 索引状态。
3. 提交分两段（实现+closeout、candidate sha 记录），不 push；完成后给出下一条可执行任务提示词，由用户调度。
