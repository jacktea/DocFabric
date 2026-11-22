# P3-T028 · 下一会话提示词

在 `/Users/xiaogang/github/jacktea/DocFabric` 本地只处理 **P3-T028：admin-web 生产产物嵌入 docfabric-server（`/admin` 同源托管）**。用户已授权本项开工：`Planned → Ready → In Progress`，认领时登记 Owner、开始状态与基线。`P3-T029`（镜像/compose）不在本会话范围。

## 开工前核对

1. `git status` / `git log -1`：预期分支 `codex/site-runtime-delivery`。规划基线为 `8e7927b`（P3-E07 登记时）；工作树可能含**未提交的 P3-E07 规划文档**（ADR-054 / deployment-packaging spec+plan / P3-T028 / P3-T029 / registry·README·DEPENDENCIES 登记改动）与 **P3-E06 联合验收在途产物**（`scripts/site-runtime-e2e.mjs` 修改、`docs/issues/evidence/screenshots/P3-E06/`）——一律保留，不 reset、不覆盖、不清理；如需提交，规划文档与本任务实现分开成组。契约基线 OpenAPI `0.74.0` / 189 操作 / 598 cases / 1334 protocol cases / 迁移 `0054`（54 迁移 / 130 表）。
2. 确认 `registry.json` 中 `P3-T028` 为 Planned / 依赖 `P7-T009` 已 Done；无阻塞。
3. 核对 [P3-T028](../phase-3/P3-T028.md) 的 Scope/Non-goals/Acceptance；如与代码现状冲突，记录冲突点并暂停受影响部分报告，不自行改口径。

## 必读顺序

`AGENTS.md` → `docs/README.md` → `registry.json` 的 `P3-E07`/`P3-T028` 条目 → [P3-T028](../phase-3/P3-T028.md) → [Phase 3 README P3-E07](../phase-3/README.md#p3-e07) → [ADR-054](../../adr/ADR-054-console-embedding-and-deployment-packaging.md)（§Decision 1 与否决记录）→ [部署打包 Spec §2/§4](../../design/deployment-packaging-spec.md) → [实施计划](../../plans/deployment-packaging-plan.md)「批次门槛与边界」。涉及 UI 行为时按 L2 读冻结基线三件套的相关条目。

## 实现范围（预期零契约变更）

1. `apps/admin-web`：生产构建 base 调整为 `/admin/`（`vite build --base=/admin/` 或等效配置）；**dev server 5173 根路径访问的既有体验不变**。
2. `backend/internal/console/`（新增）：`go:embed` 静态产物包——提交占位 `dist/index.html`（说明 console 未构建），保证裸 `go build ./...` 通过；HTTP handler：`GET /admin` → 303 `/admin/`；`GET /admin/{path}` → 命中返回静态文件、未命中回退 `index.html`；内容哈希资源 `Cache-Control: public, max-age=31536000, immutable`，`index.html`/fallback `no-store`；目录穿越防护。
3. `backend/internal/server/server.go`：注册 `/admin` 路由（Go 1.22 ServeMux 最长匹配叠加）；**不改** `/healthz`、`/readyz`、`/api/v1/`、`/`（P3-T018 跨站导航 catch-all）的既有语义，并补路由回归测试。
4. 产物同步脚本（根 `scripts/` 或 package script）：`pnpm --dir apps/admin-web build` → 拷贝 dist → `go build` 串联。
5. 同源 Origin 校验实测：Core 写路径对来自同源 `/admin` 的请求放行（必要时显式加入「与请求 Host 同源」分支）；`DOCFABRIC_CONSOLE_ORIGINS` 外部源白名单正反例不变。
6. 文档：根 README 本地开发工作流补「生产构建内嵌 `/admin`」小节；`apps/admin-web/README.md` 托管说明更新。

## 明确不做

- 不改 OpenAPI / 迁移 / 事件契约；发现必须的契约扩展先停下申报。
- 不把 site-renderer 挂入 docfabric-server；不移除 admin-web 独立静态托管能力。
- 不实现任何密钥界面（UI 生成/展示/动态修改）、renderer 维护页（ADR-054 否决记录，勿「顺手优化」）。
- 不动 `scripts/site-runtime-e2e.mjs` 与 P3-E06 在途产物；不借机重构无关模块。
- 不 push、不合并、不部署。

## 验证（定向执行）

- Go 固定 `PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH"`、`GOTOOLCHAIN=local`；`pnpm --dir backend test` 不存在，用 `go test` 定向。
- 占位态：`cd backend && go build ./... && go vet ./...`；包级测试 `go test ./internal/console/... ./internal/server/...`。
- 真实产物态：同步脚本执行后重复上述构建与测试；`pnpm --dir apps/admin-web lint test build` 全绿。
- 真实栈浏览器闭环：启动真实 Core（二进制方式），经 `http://127.0.0.1:8080/admin/` 完成未登录跳转 → 登录 → 组织 → 项目 → 文档列表；同源写请求（登录/保存/幂等创建）不被 Origin 校验拒绝；未认证 API 401；静态资源 `immutable`/304 与 `index.html` `no-store` 响应头实测。
- 证据：`docs/issues/evidence/P3-T028.md`（命令/cwd/退出码、截图、未验证项如实登记），截图目录 `docs/issues/evidence/screenshots/P3-T028/`。

## 交付与状态同步

1. 完成实现先标 `Review`；自审（注明「自审，非独立审查」）复核范围、差异、验证证据与依赖后标 `Done`。
2. 同步：`P3-T028.md` Execution Record → `registry.json`（status/baseline/candidate/review/evidence/updated_at）→ [Phase 3 README](../phase-3/README.md) P3-E07 段一句话 → `STATUS.md` 仅快照章节（如适用）；evidence 归档不写 STATUS。
3. 收尾准备 `P3-T029` 交接（镜像/compose/联合验收），但本会话不执行 T029。
