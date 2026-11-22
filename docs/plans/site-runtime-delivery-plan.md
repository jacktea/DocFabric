# 统一站点渲染运行时、受管访问入口与后台直达闭环实施计划

2026-11-20 · **`P3-T020`～`P3-T025` 全部 Done / `self_review_passed`（自审）**，`P3-E05` 已按用户逐项授权完成收口；Stage D 证据见 [P3-T025](../issues/evidence/P3-T025.md)。依据 [统一站点运行时 Spec](../design/site-runtime-and-entrypoints-spec.md) 与 [ADR-053](../adr/ADR-053-unified-site-runtime-and-entrypoints.md)。

## 基线与归属

在 `main@ef662ba` 基线之上（OpenAPI **0.71.0**、迁移 **0051**），于 Phase 3 规划增补 Epic **`P3-E05`（统一站点渲染运行时、受管访问入口与后台直达闭环）**，包含 **`P3-T020`～`P3-T025`** 共 6 项 `execution` 级本地任务。

本增补不新建 Phase 9，不重开已通过的 `P3-EXIT`、`P7-EXIT`、`P8-EXIT` 等历史 Gate，也不改变独立的 V1 发布就绪判定口径。

## 任务顺序与依赖

| 顺序 | 阶段 | Issue | 交付内容 | 前置依赖 |
| --- | --- | --- | --- | --- |
| 1 | Stage A | [P3-T020](../issues/phase-3/P3-T020.md) | 站点运行时（`SiteRuntime`）与受管入口契约、迁移与 Core API | `P3-EXIT`, `P3-T018`, `P7-EXIT`, `P2-T073` |
| 2 | Stage B-1 | [P3-T021](../issues/phase-3/P3-T021.md) | `site-renderer` 升级为无状态多站点统一运行时与不可变缓存 | `P3-T020` |
| 3 | Stage B-2 | [P3-T022](../issues/phase-3/P3-T022.md) | 读者端全链路同源网关与受限站点本地账号登录 | `P3-T021`, `P7-T009`, `P8-EXIT` |
| 4 | Stage C-1 | [P3-T023](../issues/phase-3/P3-T023.md) | 管理端组织设置：站点渲染器（Site Runtimes）管理与健康诊断 | `P3-T020`, `P2-T067` |
| 5 | Stage C-2 | [P3-T024](../issues/phase-3/P3-T024.md) | 管理端站点域名入口配置与全链路「访问真实站点」直达闭环 | `P3-T020`, `P3-T023`, `P2-T067` |
| 6 | Stage D | [P3-T025](../issues/phase-3/P3-T025.md) | 统一站点运行时全栈联合验收、本地工作流与文档收口（Done） | `P3-T022`, `P3-T024` |

### 并行与收敛机会

- **阶段 A 必须先行**：`P3-T020` 冻结并交付正式 OpenAPI `0.72.0`、Migration `0052`、TS/Go 生成代码及 Core API。
- **阶段 B 与阶段 C 可基于正式合同并行推进**：`P3-T020` 完成后，**Renderer 线（`P3-T021` → `P3-T022`）** 与 **Admin UI 线（`P3-T023` → `P3-T024`）** 互相仅依赖同一份 OpenAPI 合同与 Core 运行时，无直接耦合，可在用户授权后分别独立交付。
- **阶段 D 汇合收口**：`P3-T025` 在两线全部完成后于完整栈上完成端到端集成与浏览验收。

## 批次门槛与安全边界

1. **SSRF 与内部凭证隔离**：
   - `SiteRuntime.internalUrl` 仅组织管理员可见与可配，所有 Core 主动探测与缓存失效推送均执行协议/地址白黑名单校验（`DOCFABRIC_RENDERER_ALLOW_LOOPBACK` 默认关闭，禁止云元数据地址与重定向）；
   - `GET /api/v1/internal/runtime/resolve` 与 `/_internal/invalidate` 必须严格校验 `X-DocFabric-Renderer-Token`，绝不接受浏览器普通凭据或匿名调用。
2. **防域名接管与不可变快照保护**：
   - 保留 `0045` 的 `site_entrypoints_identity` 触发器，禁止删除或改绑已有 `(host, base_path)`，修改 `slug` 或切换默认入口必须新建记录并不可逆撤销旧记录；
   - 修改运行时、入口或 `slug` 绝对不回改历史 `publications`、候选构建包或已生成快照路由。
3. **受限零泄露与公开 HTML 零内部标识**：
   - Restricted 站点绝对不进入跨身份公共缓存，401/403 页面即使引入本地账号登录表单也绝不输出站点名称、路由或内容计数；
   - Multi-Site 默认模式下，公开 HTML 彻底移除 `siteId` 与 `coreBaseUrl`（统一走同源 `/_gateway/*`），关闭 [P8-EXIT-release-readiness-r2](../issues/evidence/P8-EXIT-release-readiness-r2.md) 记录的 Portal 公开制品标识冲突。
4. **分层验证与控本原则（避免中间任务重复高强度全仓跑批）**：
   - **中间任务（`P3-T020`～`P3-T024`）**：仅执行本任务直接改动模块对应的**定向单测、定向 Go 子测试（`-run`）、包级 `lint`/`test`/`build` 或必要契约检查**；严禁在中间任务重复跑根级全仓 `pnpm lint`/`test`/`build`、全量 49 套 `pnpm core:integration`、无关端测试或重复浏览器全链路脚本；证据直接精炼写入目标 Issue 的 `Execution Record`（无需为中间任务另建大体积 `*-commands.json` 冗长台账）。
   - **收口任务（`P3-T025`）**：集中一次性执行全仓检查、全量 DB/Core 回归与单一全栈 E2E 脚本 `scripts/site-runtime-e2e.mjs`，落盘正式 `docs/issues/evidence/P3-T025.md`。
5. **交付约定**：
   - 每项任务须经用户显式授权后，复核依赖 Done 证据与当前 Git 基线再置 `Planned -> Ready -> In Progress`；
   - 完成后先标 `Review`，复核范围、差异、验证命令及真实结果后才标 `Done`（注明自审或独立审查），同步目标 Issue 的 Execution Record 与 `registry.json`（及收口时 `evidence/`），不自行合并推送；
   - **逐项接力交接**：每项任务完成收口时，必须按 `P3-T020 → P3-T021 → P3-T022 → P3-T023 → P3-T024 → P3-T025` 顺序，结合当次实际提交 SHA 与交付事实写入 `docs/issues/handoffs/<下一ID>-next-session.md`（必须明确写出「仅跑本项定向验证」和「明确免跑项（留 `P3-T025`）」），并在最终回复末尾直接给出下一任务的完整可复制开始提示词（延续此要求，直至 `P3-T025` 全部完成）。
6. **可选后续（不纳入 `P3-E05` 阻塞范围）**：
   - 在 `site-renderer` 增加管理员鉴权预览路由 `/_preview/{previewId}`，进一步统一后台草稿预览与真实站点渲染视图。

`P3-T025` 收口结论：单一多站点 Renderer 在三站（2 公开 + 1 受限）上完成真实全栈联合验收（57 条 PASS：后台直达、公开 HTML 零内部标识与同源网关、激活/回滚/停用即时生效、受限本地登录与撤权 403、公开/受限跨站跳转、防接管、export/fixture、axe 0、1440/390），并修复跨站 `basePath`、401 表单 Origin、`site_entrypoint` 分类与冻结计数等中间任务未覆盖的集成断点。证据与未验证项见 [P3-T025](../issues/evidence/P3-T025.md)。

后续：`P3-E05` 已完成；不自动启动其他批次。V1 发布就绪继续按 P8-EXIT 的独立口径评估，不因本批次收口自动改判。
