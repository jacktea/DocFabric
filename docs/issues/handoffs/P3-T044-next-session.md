# P3-T044 Next Session Handoff（SEO、301 重定向与 AI-Ready 分发契约与迁移收口）

- 待执行任务：**`P3-T044`**（Phase 3 / `P3-E11` 首项，当前状态：**`Ready`**，未认领；需在用户明确授权后启动执行）
- 当前分支与基线：`main` @ `v1.0.5`（`71a9ea07`，附本轮立项与 Roadmap 文档整理本地修改）

---

## 1. 背景与当前进度摘要

已完成 `v1.1` 批次 A（`P3-E11`：站点 SEO、实时 301 重定向与 AI-Ready 静态分发）的 4 项产品边界拍板与正式立项：
- [ADR-068](../../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) 已设为 `Accepted`；
- [功能规格](../../design/seo-redirects-and-ai-ready-spec.md) 与 [实施计划](../../plans/seo-redirects-and-ai-ready-plan.md) 已冻结；
- `P3-T044`～`P3-T049` 六项已全部按 `execution` 粒度登记入 [registry.json](../registry.json)，其中 `P3-T044` 为 **`Ready`**，`P3-T045`～`P3-T049` 为 `Planned`。

`P3-T044` 聚焦 **契约（OpenAPI `0.95.0 → 0.96.0`）与数据库前向迁移（`0003_site_seo_and_redirects.sql`，140 → 142 表）收口**，完成后即可并行解锁 `P3-T045`（Core 运行时）与 `P3-T046`（共享 Markdown 渲染与 SEO/301 中间件）。

---

## 2. 核心设计、契约与代码锚点

- **设计依据**：
  - [ADR-068](../../adr/ADR-068-seo-redirects-and-ai-ready-distribution.md) §D1、§D2
  - [功能规格](../../design/seo-redirects-and-ai-ready-spec.md) §1～§3
  - [P3-T044 Issue 规格](../phase-3/P3-T044.md)
- **OpenAPI 与代码生成锚点**：
  - `api/openapi.yaml`、`api/PROTOCOL.md`、`api/README.md`、`api/fixtures/{cases,protocol}.json`
  - `scripts/{api-protocol,api-protocol.test,openapi-contract.test,api-codegen}.mjs`
  - 生成目标：`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`
- **数据库迁移锚点**：
  - 只读冻结基准：`backend/migrations/0001_core.sql`、`backend/migrations/0002_drawings.sql`（禁止修改一字节）
  - 新增目标：`backend/migrations/0003_site_seo_and_redirects.sql`、`backend/migrations/manifest.json`、`backend/migrations/README.md`
  - 烟测脚本：`scripts/{db-migrate.test,db-smoke,db-constraints}.mjs`
- **后端路由与占位锚点**：
  - `backend/internal/core/runtime_resolve.go`（`RuntimeEntrypointResolution` 类型消费同步）
  - `backend/internal/core/`（为 6 个新操作添加 `501` 占位处理器并在 `core-integration` 登记 `runtime-pending` 豁免）

---

## 3. 非目标与不可破坏边界

- **严禁写入运行时业务逻辑**：不实现 Core 6 个端点的业务 CRUD、环路校验或 `resolveRuntimeEntrypoint` 查询（归 `P3-T045`）。
- **严禁改动无关模块**：不改 `packages/publication-schema/*.json`（保持 V1/V2/V3 零变更）、不改 `packages/kdoc-renderer`、`apps/site-renderer` 或 `apps/admin-web` 业务代码。
- **严禁改动历史迁移与历史门禁**：`0001_core.sql`、`0002_drawings.sql` 与 42 个 `z_core_change` 触发器必须保持逐字节不变；不重开历史 `P3-EXIT`～`P8-EXIT`。
- **禁止擅自 `git push` 或开启后续任务**：完成后先标记 `Review` 自审后标 `Done`，生成 `P3-T045` / `P3-T046` 交接提示词并等待用户调度。

---

## 4. 验证基线命令（cwd `/Users/xiaogang/github/jacktea/DocFabric`）

```sh
export PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"
export GOTOOLCHAIN=local
pnpm toolchain:check
pnpm validate-contracts
pnpm codegen:check
pnpm db:smoke
pnpm db:constraints
pnpm lint
pnpm test
pnpm build
```

---

## 5. 下一会话可直接复制的启动提示词

```text
请按 AGENTS.md 与 docs/README.md 的分层阅读协议，先行读取：
- docs/issues/registry.json（定位 P3-T044 条目）
- docs/issues/phase-3/P3-T044.md
- docs/issues/handoffs/P3-T044-next-session.md
- docs/adr/ADR-068-seo-redirects-and-ai-ready-distribution.md
- docs/design/seo-redirects-and-ai-ready-spec.md

目标：认领并完成 P3-T044（OpenAPI 0.96.0 新增 6 个分发设置与重定向操作 + RuntimeEntrypointResolution 向后兼容可选字段、双端 codegen、前向迁移 0003_site_seo_and_redirects.sql 140→142 表及 501 诚实占位）。
约束：遵守 P3-T044 Non-goals（不写 Core 运行时业务逻辑、不改 Publication Schema、不改 site-renderer/admin-web、不动 0001/0002 历史迁移）；Go 命令前置 PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local。完成后跑通全量验证，更新 Execution Record/evidence/registry 并生成 P3-T045 与 P3-T046 交接提示词（不要自动 push 或开启下一任务）。
```
