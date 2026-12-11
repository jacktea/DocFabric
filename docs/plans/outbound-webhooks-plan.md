# P3-E14 实施计划：Outbound Webhooks 与外部通知闭环

- Date: 2026-12-11
- Epic: `P3-E14`（Phase 3 退出后扩展，不重开历史 `P3-EXIT`）
- ADR: [ADR-071](../adr/ADR-071-outbound-webhooks-and-notifications.md)
- Spec: [outbound-webhooks-spec.md](../design/outbound-webhooks-spec.md)
- Status: **In Progress**（2026-12-11 立项；`P3-T063` 起逐项交付）
- Baseline: `codex/v1.1-batch-d@8d1efca6`（`main` 已包含批次 A/B/C）

---

## 1. 任务拆解与并行拓扑

```mermaid
flowchart LR
    T063["P3-T063<br/>ADR-071/Spec/Plan 冻结<br/>与 registry 登记"]
    T064["P3-T064<br/>订阅与投递契约底座<br/>迁移 0005 / OpenAPI 0.98.0"]
    T065["P3-T065<br/>事件发射点补全<br/>业务事件 + 原始订阅"]
    T066["P3-T066<br/>Worker 投递器<br/>签名/退避/死信/保留期"]
    T067["P3-T067<br/>渠道适配器<br/>Webhook/飞书/企微/钉钉/Slack/SMTP"]
    T068["P3-T068<br/>管理端订阅/投递/测试 UI"]
    T069["P3-T069<br/>两轮真实全栈验收<br/>与批次收口"]

    T063 --> T064
    T064 --> T065
    T064 --> T066
    T065 --> T066
    T066 --> T067
    T064 --> T068
    T067 --> T068
    T065 --> T069
    T066 --> T069
    T067 --> T069
    T068 --> T069
```

1. **[P3-T063](../issues/phase-3/P3-T063.md)**：冻结 ADR-071、功能规格与实施计划，登记 `P3-E14`、`P3-T063`～`P3-T069` 到 `registry.json` 与 Phase 3 README；同步 ADR 索引、ROADMAP 与 STATUS 快照；不写产品代码。
2. **[P3-T064](../issues/phase-3/P3-T064.md)**：迁移 `0005_outbound_webhooks.sql`（3 张表 + 分发触发器 + 组织审计白名单扩展）、OpenAPI `0.98.0`（18 个新操作与 schema）、Go interface/TS 生成物、`api/fixtures` 同步、Core 订阅/SMTP/投递记录 API 与权限、secret 密文（独立 AAD）与掩码、SSRF 写入校验。
3. **[P3-T065](../issues/phase-3/P3-T065.md)**：事件发射点补全 —— 审核决策触发器、批注提及触发器、站点激活触发器、Worker 构建失败发射、Worker 每日过期扫描（幂等）；`notification.event.v1` 信封契约与原始事件订阅匹配；发射链路单测与集成测试。
4. **[P3-T066](../issues/phase-3/P3-T066.md)**：Worker 投递循环（claim/并发/至少一次）、HMAC-SHA256 签名与信封、指数退避与死信分类、投递记录更新、保留期清理、一键测试入队、配置项与 Worker smoke 扩展。
5. **[P3-T067](../issues/phase-3/P3-T067.md)**：5 类渠道适配器（通用 Webhook、飞书、企微、钉钉、Slack、SMTP），统一渲染模板、加签、长度截断、渠道响应解析与错误码映射；本地 mock 与单测覆盖。
6. **[P3-T068](../issues/phase-3/P3-T068.md)**：管理端组织「通知与 Webhooks」与项目「通知」两处页面（订阅 CRUD、SMTP 配置、投递记录筛选、一键测试、一次性 secret、412 保留草稿、归档只读），服务层 Http/Fixture 双实现与单测。
7. **[P3-T069](../issues/phase-3/P3-T069.md)**：两轮真实隔离全栈验收（一次性 PostgreSQL/RustFS/Meilisearch + 真实 Core/Worker + 本地 HTTP 接收端/IM mock/SMTP 捕获 + 生产 admin-web + Chromium），覆盖 Spec §9 S1～S13；运行全部根级门禁；编写证据、批次交接与 registry 收口。

---

## 2. 交付物

- 迁移：`backend/migrations/0005_outbound_webhooks.sql`、`manifest.json`、`README.md`（`0005` 小节）；
- 契约：`api/openapi.yaml`（`0.98.0`）、`backend/internal/coreapi/api.gen.go`、`packages/core-client/src/schema.gen.ts`、`tools/codegen/manifest.json`、`api/fixtures/{cases,protocol}.json`；
- Core：`backend/internal/core/`（订阅、投递记录、SMTP 配置、密文 AAD、SSRF 写入校验、事件发射辅助）；
- Worker：`backend/internal/worker/`（投递循环、适配器包、过期扫描、保留期清理）、`backend/cmd/worker/main.go` 装配；
- Admin：`apps/admin-web/src/components/organizations/OrganizationNotificationsView.tsx`、`apps/admin-web/src/components/notifications/*`、`apps/admin-web/src/services/webhookService.ts`、导航与路由接线；
- 测试与验收：Go 单测/集成、admin-web `src/tests/p3-t064*.test.ts`～`p3-t068*.test.ts`、`docs/issues/evidence/P3-T069-acceptance.mjs` 与 `P3-T069-report.json`；
- 文档：ADR-071、本计划、功能规格、`docs/issues/phase-3/P3-T063..T069.md`、证据 `P3-T063..T069.md`、交接文件与批次 closeout。

---

## 3. 边界与风险

- **零新基础设施 / 零新前端依赖**：不引入 MQ、缓存、协同服务或表单库；SMTP 用 Go 标准库。
- **契约与迁移纪律**：`0001`～`0004` 逐字节不变；OpenAPI 只做增量，既有 272 操作语义零变更；`validate-contracts`/`codegen:check` 必须保持可复现。
- **fixtures 白名单**：`api/fixtures/` 只允许 `cases.json` / `protocol.json` / `mcp-protocol.json` 三个文件（`scripts/openapi-contract.mjs` 硬断言），新增用例必须并入现有文件，且保持既有字节稳定（必要时用拼接脚本避免全量重排）。
- **门禁期望值同步**：`scripts/db-smoke.mjs` 的迁移列表/表数量/`expectedTables`/升级探针、`scripts/openapi-contract.test.mjs` 的版本与操作数需随 `0005` 与 `0.98.0` 更新。
- **worker smoke**：新增投递循环与过期扫描需在 `pnpm worker:smoke` 中覆盖真实数据库 claim/重试/死信路径。
- **SSRF 与 secret 生命周期**：写路径与投递路径双重校验；测试环境仅通过显式 `ALLOW_LOOPBACK` 类开关放开环回。
- **验收环境**：两轮完全隔离（独立容器/端口/临时目录），本地 mock 渠道与 SMTP 捕获服务随脚本启动与清理；不复用上一轮数据。
- **不外发正文**：验收必须显式 grep 正文标记，证明零泄露。

---

## 4. 验证命令（cwd `/Users/xiaogang/github/jacktea/DocFabric`）

前置：`PATH="/Users/xiaogang/sdk/go1.25.5/bin:$PATH" GOTOOLCHAIN=local`

```bash
# 契约与迁移
pnpm validate-contracts
pnpm codegen:check
pnpm db:smoke
pnpm db:constraints

# Core / Worker 集成
pnpm core:integration
pnpm worker:smoke

# 全仓
pnpm toolchain:check
pnpm lint
pnpm test
pnpm build

# 两轮验收
node docs/issues/evidence/P3-T069-acceptance.mjs --run round-1
node docs/issues/evidence/P3-T069-acceptance.mjs --run round-2
```

---

## 5. 收口标准

- `P3-T063`～`P3-T069` 全部 `Done` / `self_review_passed`（注明自审）；
- 两轮验收 `0` fail / `0` unverified，机读报告 `passed=true`；
- 根级 10 条命令全部退出码 `0`，`core:integration` `290/290` 零豁免；
- 证据、交接、`registry.json`、Phase 3 README、`STATUS.md` 快照与 ROADMAP 状态行同步；
- 仅在 `codex/v1.1-batch-d` 本地提交，不 push、不自动合并远端 `main`。
