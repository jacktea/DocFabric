# ADR-054 — 管理端嵌入 Core 与部署打包收口

- Status: Accepted（2026-11-20 用户确认方向与否决项；`P3-E07` 的 `P3-T028` / `P3-T029` 已按本 ADR 交付，证据 [P3-T028](../issues/evidence/P3-T028.md)、[P3-T029](../issues/evidence/P3-T029.md)；同日批次门槛复核 Pass，交付验证在基线 `76b607e` 上复现，证据 [P3-E07](../issues/evidence/P3-E07.md)）
- Date: 2026-11-20
- Scope: admin-web 生产产物经 `go:embed` 嵌入 `docfabric-server`、site-renderer 容器镜像化交付、部署凭证口径（`DOCFABRIC_RENDERER_SECRET` 仅经部署环境注入）及被否决的配置界面方案

## Context

[ADR-053](ADR-053-unified-site-runtime-and-entrypoints.md) 之后，应用面收敛为三个进程：`docfabric-server`（Core API）、`docfabric-worker`、site-renderer（无状态多站点 Node 运行时）；admin-web 是无进程的静态产物。但部署侧仍有三处断层：

1. **admin-web 生产托管无默认去处**：[README](../../README.md) 要求「生产入口必须将同源 `/api/v1` 反代至 Core」（`docfabric_session` cookie 依赖同源），每个自托管部署都要自建反代规则；
2. **site-renderer 无交付物形态**：只有 `pnpm dev` / `node dist/server/entry.mjs` 的裸进程口径，无镜像、无编排，部署者需要自行拼装 Node 运行时与环境；
3. **部署凭证无生成口径**：`DOCFABRIC_RENDERER_SECRET`（≥16 字符、Core 与 Renderer 一致）由部署者手工编造，容易弱化或两态漂移。

外部依赖保持三个基础设施进程（PostgreSQL / Meilisearch / RustFS-S3），本 ADR 不改变它们的边界。

## Decision

### 1. admin-web 生产产物嵌入 docfabric-server（`/admin`）

- admin-web 生产构建（`vite build --base=/admin/`）产物拷贝至 `backend/internal/console/dist/`，由 `go:embed` 编入 `docfabric-server` 二进制；server 在 `/admin`（303 → `/admin/`）与 `/admin/*` 托管该 SPA。
- 静态资源以内容哈希文件名提供 `immutable` 强缓存；`index.html` 与 SPA fallback 固定 `no-store`。路由匹配不触碰既有根路由：`/healthz`、`/readyz`、`/api/v1/` 与 P3-T018 跨站导航根 catch-all（`/`）语义不变。
- **开发工作流不变**：本地仍用 Vite dev server（5173 + 代理）；embed 只影响生产构建。未构建 console 产物时 Go 构建不失败（提交占位 `dist/index.html`），只是 `/admin` 返回占位说明页。
- 收益：单二进制自带「同源 `/admin` + `/api/v1`」，消除自建反代硬性要求；admin 与 OpenAPI 契约版本随同一二进制对齐。既有独立静态托管（拓扑 B 的 `admin.acme.com`）仍可作为反代目标，不因 embed 被移除。

### 2. site-renderer 以容器镜像交付，进程形态不变

- Renderer 保持 ADR-053 的无状态多站点 Node 运行时（`node dist/server/entry.mjs`），**不做 Go 重写、不做静态化为默认形态**；交付形态收口为一个容器镜像（多阶段构建：`pnpm build` → 非 root `node`，`HOST=0.0.0.0`）。
- `deploy/compose.yaml` 增补可选 `apps` profile：server / worker / renderer 三个应用服务与既有基础设施栈组合，一条命令拉起全栈。
- 部署拓扑继续遵循 [site-runtime-and-entrypoints-spec §6.2](../design/site-runtime-and-entrypoints-spec.md)：拓扑 A（单域名同源自托管）与拓扑 B（多品牌独立域名，反代保留原始 `Host`）。HTTPS 终止与 Host 保留归前置反代职责，本 ADR 不引入。

### 3. 部署凭证口径：仅经部署环境注入，不进任何用户界面

- `DOCFABRIC_RENDERER_SECRET` 只经 env / 编排密钥注入 Core 与 Renderer 两端；管理端**不提供**密钥生成、展示、复制或修改功能。
- 生成口径：部署文档统一 `openssl rand -hex 32`（或等强度工具）；可选为 `docfabric-server` 增加 `gen-secret` 辅助子命令（实现期决定，非必需）。
- 不做运行时动态修改：密钥变更 = 重新部署两端。若未来确需在线轮换，须先立项双密钥过渡窗协议（`SECRET` + `SECRET_NEXT` 渐切），不因本 ADR 预留隐式通道。
- 生产默认 `DOCFABRIC_RENDERER_ALLOW_LOOPBACK=false` 维持 SSRF 防护；`DOCFABRIC_RENDERER_PUBLIC_URL` 的 host 必须与浏览器实际访问 Host 一致（入口按 Host 精确匹配）。

### 4. 目标部署形态

除三个基础设施进程（PostgreSQL / Meilisearch / RustFS）外，应用面恰好三个可启动单元：`docfabric-server`（内嵌 admin）、`docfabric-worker`、site-renderer 容器（或等价 Node 进程）。

## Consequences

- admin-web 任何变更需重新编译 `docfabric-server` 才进入生产——可接受：monorepo 单版本线，换来契约版本强对齐与部署面缩减。
- Go 构建新增对前端产物目录的软依赖（占位文件保证裸 `go build ./...` 通过）；发布脚本需先 `pnpm --dir apps/admin-web build` 再 `go build`。
- Renderer 镜像引入 Node 运行时依赖（镜像内固化，部署主机无感）；「消灭 Node」被明确否决，见下。
- 组合验收（`P3-T029`）需真实容器环境；仓库内不引入 k8s/Helm/CI 发布流水线，仍归后续阶段。

## Alternatives Considered（否决记录）

以下方案于 2026-11-20 与用户讨论后否决，登记于此防止后续任务重新提出：

1. **管理端 `DOCFABRIC_RENDERER_SECRET` 生成器 + 界面可见可复制 + 动态修改**：
   - 该密钥是全部组织共享的平台级内部凭证（认证 Core↔Renderer 内部 resolve 与 `/_internal/invalidate`），暴露到组织级界面 = 任一组织管理员获得影响所有组织 renderer 的凭证，跨租户越权；与 P3-T023 已建立的「非管理员连 `internalUrl` 都双重掩码」方向相反。
   - 动态修改无轮换协议：Core 单方面换钥瞬间全部 renderer 401，且 env 与 DB 形成双事实源、多副本不一致。
2. **site-renderer 维护页配置 `DOCFABRIC_CORE_URL`/`SECRET`（env 注入维护密码）**：
   - 逻辑自悖：能注入密码 env 就能直接注入这两个 env，维护页未降低任何配置成本；
   - 凭证收割面：维护页可将 `CORE_URL` 改向任意地址，而 renderer 是受限站点读者凭证（登录、会话、搜索）的必经代理，等于给刻意零管理面的读者端组件（[ADR-007](ADR-007-renderer-isolation.md)）加一个可劫持一切凭证的特权端点；
   - 破坏无状态：页面配置需本地持久化，实例池逐台配置、漂移不可审计。
3. **Go 重写 site-renderer**：P3-T021/T022 刚交付并全栈验收（104 单测 + 57 E2E）的服务端面整体重做，高风险零功能收益。
4. **renderer 默认静态导出嵌入 Go**：丢失多站点按请求解析、激活/回滚 2~5 秒生效、受限站点逐请求鉴权、同源网关四个核心性质；静态导出保留为显式 `export` 模式（CDN/OSS 可选通道），不升为默认。
5. **消灭 Node 依赖（「Go 版 renderer」）**：应用进程数本就已是三个（renderer 本来就占一个）；把 Node 装进容器镜像即达成「部署主机无 Node」，无需重写。

## Follow-ups

- `P3-T028`：admin-web 嵌入实现（vite base、embed 编排、路由、缓存头、同源 Origin 校验实测、README 更新）——**已交付**（Done / `self_review_passed`，证据 [P3-T028](../issues/evidence/P3-T028.md)）。
- `P3-T029`：部署编排收口（renderer 镜像、compose `apps` profile、密钥生成文档、全栈联合验收）——**已交付**（Done / `self_review_passed`；`docfabric-server gen-secret` 按 §Decision 3 的可选项实现，容器联合验收 15 PASS / 0 unverified，证据 [P3-T029](../issues/evidence/P3-T029.md)）。
- 远期候选（不因本 ADR 自动立项）：双密钥在线轮换协议；`docfabric-server` 单二进制内嵌 renderer 的自包含发行形态（需重新评估 Node 嵌入可行性）。
