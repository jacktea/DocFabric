# P3-E14 批次收口交接 — Outbound Webhooks 与外部通知闭环

- 生成时间：2026-12-12
- 当前分支 / 基线：`codex/v1.1-batch-d`，`P3-T069` 基线 `8f244499`；批次最终本地提交 `9e772ab0`
- 批次状态：`P3-E14` 的 `P3-T063`～`P3-T069` 全部 **Done / `self_review_passed`（自审）**
- 推送边界：**仅本地分支提交（`08eeb7e2`、`caa65585`、`8f244499`、`9e772ab0`），未 push、未合并 `main`、未跑远端 CI**

## 1. 收口事实

- 契约：OpenAPI **0.98.0 / 290 操作**；迁移 **0001..0005 / 146 表**；`42` 个 `z_core_change`；`0005` 新增 8 个触发器（fan-out、编辑决定 ×2、提及、激活、订阅/投递/SMTP 审计 ×3）。
- 功能：组织/项目双层 Webhook 订阅；订阅创建幂等与强 ETag；一次性 secret（AES-256-GCM，AAD `docfabric-notify-v1`）；8 类业务事件（提审/退回/批准、批注提及、站点激活/构建失败、文档即将过期/已过期）与可选原始 `core.change.v1`；独立投递循环（会话语义 claim、30s…24h 退避、死信、保留期清理）；5 类渠道（通用 Webhook / 飞书 / 企微 / 钉钉 / Slack / SMTP）；组织级 SMTP 配置；管理端组织「通知与 Webhooks」与项目「通知」页。
- 验收：两轮真实隔离全栈（一次性 PG 17.2 + RustFS + Meilisearch + 真实 Core/Worker + 生产 admin-web + Chromium/axe），每轮 `85` checks，合计 `170`；`0` fail / `0` unverified / `0` pageerror；报告 `passed=true`。
- 根级门禁：`toolchain:check`、`validate-contracts`、`codegen:check`、`db:smoke`、`db:constraints`、`core:integration`（`290/290` 零豁免）、`worker:smoke`、`lint`、`test`、`build` 全部退出码 `0`。
- 证据：[P3-T069.md](../evidence/P3-T069.md) · [P3-T069-report.json](../evidence/P3-T069-report.json) · [P3-T069-gates.json](../evidence/P3-T069-gates.json)；各门禁日志 `docs/issues/evidence/logs/P3-T069/gate-*.log`；通过态截图 `docs/issues/evidence/screenshots/P3-T069/`。
- 验收脚本：`docs/issues/evidence/P3-T069-acceptance.mjs` + `lib/{p3t069-stack,p3t069-mocks,p3t069-browser}.mjs`；支持 `--run round-1|round-2|gates`、`P3T069_FRESH`、`P3T069_KEEP_STACK`。
- 已知偏差/局限（细节见证据 §5）：S7 以 `DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS=3` + SQL rewind 断言 30s/120s 差额（`WebhookBackoff` 无缩短开关）；IM/SMTP 由真实 Worker 打到本地协议 mock，不代表第三方租户配置；S12 axe/焦点覆盖范围有限；UI 表单用 `localtest.me` 解析到环回地址以通过写时 SSRF 校验。
- 产品缺陷归属：S12 暴露 `P3-T068` 在线接线缺失（生产 console 无 `service` prop 时落 Fixture）；已最小修复 `apps/admin-web/src/components/notifications/OrganizationNotificationsView.tsx` 并同步 `docs/design/admin-ui-migration-inventory.json` 哈希，未改契约；T064～T067 未发现新增缺陷。

## 2. 本批次文件与契约锚点

- 迁移：`backend/migrations/0005_outbound_webhooks.sql`（0001～0004 逐字节未动，基线 `775f3acb`）。
- OpenAPI：`api/openapi.yaml` 通知类 18 操作；生成类型 `packages/core-client/src/schema.gen.ts`。
- Core：`backend/internal/core/webhook_*.go`、`notification_smtp.go`；Worker：`backend/internal/worker/webhook_*.go`、`publication_builds.go`。
- 管理端：`apps/admin-web/src/services/webhookService.ts`、`components/notifications/OrganizationNotificationsView.tsx`、`App.tsx`、`components/shell/{WorkspaceSlot,ProjectAppShell}.tsx`。
- 契约文档：`docs/design/outbound-webhooks-spec.md`、`docs/adr/ADR-071-outbound-webhooks-and-notifications.md`。
- 验收夹具/证据：`docs/issues/evidence/P3-T069-*`、`scripts/acceptance-harness.mjs`（共享生命周期/升级演练/Playwright 诊断）。

## 3. 非目标边界

- 不 push、不合并 `main`、不跑远端 CI；本地提交已由主会话完成，push/合并需用户显式授权。
- 不自动开始下一条 Issue；`P9-E01`（Yjs 实时协同）保持 `Deferred`。
- 不修改 `0001`～`0005` 迁移、OpenAPI、KDoc/Publication/Search/MCP 冻结契约；不重开 `P0-EXIT`～`P8-EXIT`。
- 不把本地协议 mock 的通过说成第三方 IM/SMTP 租户端到端验证；不把 axe 单次扫描说成全站无障碍审计。

## 4. 下一阶段候选

1. **`v1.2` 首个 Issue**：按 [ROADMAP](../plans/ROADMAP.md) 的「阶段二：`v1.2` — 嵌入式分发与企业生产运维」选择首项（Context Help SDK / 企业运维控制面）。需要用户先拍板范围并登记 `registry.json`，不得自动开始。
2. **`P9-E01`（Yjs 实时协同）**：原始规划唯一剩余 Epic，保持 `Deferred`；除非用户显式重启，不评估实现。
3. **批次 D 的后续运维项**（非本批次范围，归 `v1.2`）：DLQ 批量重放、告警升级、渠道配置探测、历史事件重放。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P3-E14 的 P3-T063～P3-T069 均为 Done，P3-T069 handoff 指向本文件）
2. docs/issues/evidence/P3-T069.md、P3-T069-report.json、P3-T069-gates.json 与 docs/issues/handoffs/P3-E14-closeout-next-session.md
3. docs/plans/ROADMAP.md 的「阶段二：v1.2」与 docs/issues/phase-9/README.md#p9-e01
4. 如需复核基线：docs/design/outbound-webhooks-spec.md、docs/adr/ADR-071-outbound-webhooks-and-notifications.md

当前事实：P3-E14 已在 codex/v1.1-batch-d 本地完成两轮真实隔离验收（每轮 85 checks / 0 fail / 0 unverified / 0 pageerror）与根级 10 门禁（10/10 退出码 0）；批次已本地提交（最终 9e772ab0），未 push、未合并 main。S12 暴露并修复了 P3-T068 的在线 HttpWebhookService 接线缺陷（归属 T068）。

请先向用户确认下一阶段授权，不要自动开始：
A. 若用户选择 v1.2：按 ROADMAP 阶段二列出首项候选与依赖，完成范围拍板后在 registry 登记新 Issue（Planned/Ready），再单独认领执行；不要在本次回复中直接实现。
B. 若用户选择 P9-E01：说明其 Deferred 状态、重启所需的前置决策与资源，等待显式授权后再登记。
C. 若用户要求推送/合并 P3-E14：本地提交已就绪（9e772ab0）；push 与合并 main 需用户明确授权，默认不执行。
```
