# 部署打包收口 Spec（P3-E07）

2026-11-20 · 规划登记；`P3-T028`、`P3-T029` 已全部交付（Done / `self_review_passed`，状态演进见 §5）。依据 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md)（管理端嵌入 Core 与部署打包收口）。目标：把「除三个基础设施进程外，应用面恰好三个可启动单元」的部署形态落成可复验的交付物，并固化部署凭证口径。

## 1. 目标形态

```
外部基础设施（本 Spec 不改变）：PostgreSQL · Meilisearch · RustFS(S3)

应用单元（恰好三个）：
  docfabric-server   ─ Core /api/v1 + /healthz /readyz + 内嵌 /admin（P3-T028）
  docfabric-worker   ─ Outbox Worker（无 HTTP）
  site-renderer 容器  ┈ 无状态多站点 Node 运行时（ADR-053 不变）
```

- 拓扑沿用 [site-runtime-and-entrypoints-spec §6.2](site-runtime-and-entrypoints-spec.md)：拓扑 A 单域名同源自托管（`/admin`、`/api/v1`、`/s/*` 同域）与拓扑 B 多品牌独立域名（反代保留原始 `Host`）。
- HTTPS 终止、Host 保留、DNS 归前置反代；本批次不引入网关代码。

## 2. P3-T028 管理端嵌入 docfabric-server

### 2.1 行为口径

1. 生产构建：`apps/admin-web` 以 `/admin/` 为 base 产出静态产物（dev 工作流不变：Vite dev server 5173 + 代理，仍从根路径访问）。
2. 嵌入：构建产物同步至 `backend/internal/console/dist/`（`go:embed`）；仓库提交占位 `dist/index.html`（说明「console 未构建」），保证裸 `go build ./...` 与既有 CI 命令不因前端产物缺失而失败。
3. 路由（Go 1.22 ServeMux 最长匹配，语义叠加不改写既有路由）：
   - `GET /admin` → 303 `/admin/`；
   - `GET /admin/{file}` → 命中则返回静态文件；未命中回退 `index.html`（SPA hash 路由深链兜底）；
   - `/healthz`、`/readyz`、`/api/v1/`、`/`（P3-T018 跨站导航）完全不变。
4. 缓存头：内容哈希命名的静态资源 `Cache-Control: public, max-age=31536000, immutable`；`index.html` 与 SPA fallback `Cache-Control: no-store`。
5. 会话与写保护：`docfabric_session` 同源语义不降级；Core 写路径 Origin 校验对「同源 `/admin`」放行的行为以实测固化（必要时在 Origin 校验中显式加入「与请求 Host 同源」分支，保持 `DOCFABRIC_CONSOLE_ORIGINS` 对外部源的既有白名单语义）。

### 2.2 明确非目标

- 不把 renderer 挂入 docfabric-server；不移除独立静态托管（拓扑 B `admin.acme.com` 反代 `dist/` 仍可用）。
- 不改 dev 工作流、不改 OpenAPI / 迁移 / 事件契约（预期零契约变更）。
- 不在 `/admin` 引入服务端渲染、CSP 注入或新的鉴权层（鉴权仍全部由 `/api/v1` 会话承担）。

### 2.3 验收要点

- [ ] 裸 `go build ./...`（占位态）与「先 pnpm build 再 go build」（真实产物态）均通过；server 二进制含 embed 产物。
- [ ] 真实浏览器经 `http://127.0.0.1:8080/admin/` 完成登录 → 组织 → 项目 → 文档列表闭环；未登录访问受保护 API 仍 401。
- [ ] 同源写请求（登录、保存、幂等创建）不被 Origin 校验拒绝；外部源仍按 `DOCFABRIC_CONSOLE_ORIGINS` 白名单工作（正反例）。
- [ ] 静态资源 304/immutable 与 `index.html` no-store 响应头实测；`/`、`/api/v1/*`、跨站导航回归不失败。
- [ ] admin-web lint / test / build 与 site-renderer 测试照旧全绿；dev 模式 5173 体验无变化。

## 3. P3-T029 部署编排与凭证口径收口

### 3.1 交付物

1. `apps/site-renderer` 容器镜像定义（多阶段：依赖安装 + `pnpm build` → 运行层非 root `node dist/server/entry.mjs`，`HOST=0.0.0.0`，`PORT` 可注入；镜像内固化 Node 运行时版本与仓库 pin 一致）。
2. `backend` 两个 Go 二进制的镜像定义（或同一构建上下文的两个 target），多阶段 `go build`，静态编译产物。
3. `deploy/compose.yaml` 增补可选 `apps` profile：`server` / `worker` / `renderer` 三服务 + 健康检查（server `/readyz`、renderer `/_healthz`、worker 日志就绪），与既有基础设施栈（PostgreSQL / Meilisearch / RustFS）同网互联；env 对齐根 `.env` 口径。
4. 部署文档：根 README 增补「生产/自托管部署」章节——三单元拓扑 A/B 实操、`DOCFABRIC_RENDERER_SECRET` 生成口径（`openssl rand -hex 32`，可选 `gen-secret` 子命令由实现期决定）、`ALLOW_LOOPBACK` 生产默认 false、Host 一致性要求。
5. （可选，实现期决定）`docfabric-server gen-secret`：输出符合 16..256 约束的随机密钥到 stdout，不落盘、不进日志。

### 3.2 明确非目标

- 不引入 Kubernetes / Helm / CI 发布流水线；不做 HTTPS 终止与证书管理。
- 不实现密钥在线轮换（双密钥过渡窗为远期候选，见 ADR-054 Follow-ups）。
- 不改变 renderer 的四种运行模式与 ADR-007 隔离边界；不把 `DOCFABRIC_CORE_URL`/`SECRET` 做成任何形式的界面配置（ADR-054 否决记录第 2 条）。

### 3.3 验收要点

- [ ] `docker compose -f deploy/compose.yaml --profile apps up -d --wait` 一条命令拉起六服务（三基础设施 + 三应用）且全部 healthy。
- [ ] 容器拓扑下完成真实闭环：浏览器 `http://<server>/admin/` 登录 → 建站 → 配置来源 → 构建激活 → 「访问真实站点」打开 renderer 托管入口；激活回滚在不重启容器下 2~5 秒生效（失效推送走容器网络 `internal_url`）。
- [ ] 受限站点在容器拓扑下回归：401 登录、`no-store, private` + `Vary`、撤权后通用 403。
- [ ] `ALLOW_LOOPBACK=false`（默认）下探活/推送对私网目标被 SSRF 守卫拒绝的行为有正例记录；本地开发文档说明何时需要 true。
- [ ] 文档口径与 `.env.example`、[deploy/README.md](../../deploy/README.md) 一致，无「计划中命令写成已存在」。

## 4. 安全边界（全批次）

1. `DOCFABRIC_RENDERER_SECRET` 仅经部署环境注入两端；不出现在管理 UI、日志、事件或任何 HTTP 响应体。
2. Renderer 维护页 / 界面配置 Core 地址与密钥的方案按 ADR-054 否决记录执行，不实现。
3. `/admin` 静态托管不引入新的服务端鉴权例外：一切业务鉴权仍在 `/api/v1`；embed 内容不含构建期机密。
4. 容器以非 root 运行；镜像不内置任何真实密钥（示例值仅限 `.env.example` 占位）。

## 5. 状态

- 2026-11-20：Spec 随 ADR-054 起草登记；`P3-T028`、`P3-T029` 均 Planned / 未认领；实现与验证证据由各 Issue 的 Execution Record 与 `docs/issues/evidence/` 承载，收口后回填本节。
- 2026-11-20：`P3-T028` 已交付（Done / `self_review_passed`，零 OpenAPI / 迁移 / 事件契约变更）：`/admin/` 同源托管、`DOCFABRIC_ADMIN_BASE` 仅供 `console:embed` 注入、immutable/no-store 缓存头、同源 Origin 始终放行；dev 5173、`vite preview` 与拓扑 B 根路径静态托管零回归（证据 [P3-T028](../issues/evidence/P3-T028.md)）。`P3-T029`（镜像 / compose `apps` profile / 容器联合验收）当时为 Planned / 未认领。
- 2026-11-20：`P3-T029` 已交付（Done / `self_review_passed`，零契约变更）：`deploy/docker/site-renderer.Dockerfile`（多阶段、非 root `node`、multi-site 产物、`pnpm deploy --prod`）与 `deploy/docker/backend.Dockerfile`（`server`/`worker` distroless nonroot，server 内嵌 `/admin`）；`deploy/compose.yaml` `apps` profile 六服务一条命令 healthy（首次初始化先迁移空库）；`docfabric-server gen-secret` 与两二进制 `healthcheck` 子命令；根 README/deploy README/`.env.example` 凭证与拓扑口径；容器拓扑联合验收 15 PASS / 0 unverified（登录→建站→发布→直达、激活 27ms/回滚 24ms 不重启、受限 401/`no-store, private`+`Vary`/403、`ALLOW_LOOPBACK=false` SSRF 正例）；非容器回归全绿（证据 [P3-T029](../issues/evidence/P3-T029.md)）。`P3-E07` 两项交付完毕。
- 2026-11-20：`P3-E07` 批次门槛复核 **Pass / `self_review_passed`**（基线 `76b607e`，自审）：交付时全部关键验证在基线上复现且数字一致——容器 e2e 15 PASS / 0 unverified（激活 21ms / 回滚 29ms、镜像 ID 逐字节一致）、`core:integration` 3549 / 189 / 1493、admin 565、renderer 104、`admin-console-browser` 14 PASS、`validate-contracts` / `codegen:check` / 根 `lint` 全 0；文档面逐项核对一致，修正本 Spec 头部 1 处过期声明（证据 [P3-E07](../issues/evidence/P3-E07.md)）。
