# 部署打包收口实施计划（P3-E07）

2026-11-20 · 规划登记（两项现已全部交付，Done / `self_review_passed`：`P3-T028` 证据 [P3-T028](../issues/evidence/P3-T028.md)、`P3-T029` 证据 [P3-T029](../issues/evidence/P3-T029.md)）。依据 [部署打包 Spec](../design/deployment-packaging-spec.md) 与 [ADR-054](../adr/ADR-054-console-embedding-and-deployment-packaging.md)（含与用户讨论后否决的界面配置 / Go 化 renderer / 静态化默认等替代方案记录）。

## 基线与归属

在 `codex/site-runtime-delivery@8e7927b`（P3-E06 两项已交付、联合收口另行授权）、契约 **0.74.0 / 189 操作**、迁移 **0054（54 迁移 / 130 表）** 的既有事实上增补 Epic **`P3-E07`（部署打包收口：管理端嵌入与三单元交付）**，含 **`P3-T028`、`P3-T029`** 两项 `execution` 级本地任务。

不新建 Phase，不重开 `P3-EXIT`/`P7-EXIT`/`P8-EXIT` 历史 Gate，不改变 V1 发布就绪独立判定口径；预期**零 OpenAPI / 迁移 / 事件契约变更**。

## 任务顺序与依赖

| 顺序 | Issue | 交付内容 | 前置依赖 |
| --- | --- | --- | --- |
| 1 | [P3-T028](../issues/phase-3/P3-T028.md) | admin-web 生产产物 `go:embed` 嵌入 `docfabric-server`（`/admin` 托管、vite base、构建编排、缓存头、同源 Origin 校验实测、README 更新） | `P7-T009`（控制台会话同源语义） |
| 2 | [P3-T029](../issues/phase-3/P3-T029.md) | renderer 容器镜像、Go 二进制镜像、compose `apps` profile、密钥生成与部署文档、容器拓扑全栈联合验收 | `P3-T028`, `P3-T025` |

`P3-T029` 的联合验收以 `P3-T028` 为前置：一条命令全栈闭环中 admin 由 server 托管才成立；`P3-T025` 提供全栈 E2E 的既有口径与脚本基线（`scripts/site-runtime-e2e.mjs`）。

## 批次门槛与边界

1. **路由不回归**：`/healthz`、`/readyz`、`/api/v1/`、`/`（P3-T018 跨站导航）语义逐项回归；`/admin` 只做叠加。
2. **契约冻结**：两任务均预期零契约变更；如实现中发现必须的契约扩展，先停下按仓库规则申报，不私自 additive。
3. **凭证口径**：`DOCFABRIC_RENDERER_SECRET` 只经部署环境注入；ADR-054 否决记录的三个界面方案不实现、不留半成品入口。
4. **dev 工作流不变**：Vite dev server（5173）与 `pnpm --dir apps/site-renderer dev` 的既有体验零变化；embed 与镜像只影响生产形态。
5. **验证口径**：各自定向验证（Go 包级测试 + admin lint/test/build + 浏览器实测）后，`P3-T029` 做一次容器拓扑联合验收（六服务 healthy + 建站/激活/访问闭环 + 受限站点回归），记录实际命令、退出码与证据路径。
6. **交付约定**：逐项 `Planned → Ready → In Progress` 须用户授权；完成先标 `Review`，复核后 `Done`（自审注明）；同步 registry、phase README、DEPENDENCIES 与 STATUS 快照；不自动 push/合并/部署。

## 交付物落点（预期，实现期可微调）

| 类别 | 落点 |
| --- | --- |
| Go 静态托管 | `backend/internal/console/`（embed + handler + 测试），`server.go` 挂 `/admin` |
| 前端构建 | `apps/admin-web` base 调整与构建脚本；产物同步脚本（根 `scripts/` 或 package script） |
| 镜像 | renderer 与 backend 的 Dockerfile（多阶段、非 root） |
| 编排 | `deploy/compose.yaml` `apps` profile + healthcheck；`deploy/README.md` 增补 |
| 文档 | 根 README 部署章节、`.env.example` 注释核对、本 Spec §5 状态回填 |

## 后续候选（不纳入本批次）

- 双密钥在线轮换协议（`SECRET` + `SECRET_NEXT` 过渡窗）；
- `docfabric-server` 单二进制内嵌 renderer 的自包含发行形态；
- Kubernetes / CI 发布流水线。

均需另立 Issue 并经用户授权，不因本批次登记自动进入队列。
