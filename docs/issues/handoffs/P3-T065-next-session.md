# P3-T065 下一会话交接（历史记录）

> 本文件按「每项任务 Done 生成下一任务 handoff」规则生成。`P3-T065` 已在本批次同一会话内完成，无待办；实际下一候选是 [`P3-T066`](../phase-3/P3-T066.md)，交接见 [`P3-T066-next-session.md`](P3-T066-next-session.md)。

## 进度摘要

- `P3-T064`（契约底座）与本任务在同一会话连续交付：迁移 `0005`、OpenAPI `0.98.0`、Core 18 操作、通知事件 Schema/夹具/运行器校验。
- `P3-T065` 已完成：编校/提及/激活触发器、Worker 构建失败与过期扫描发射、通知信封正式契约（21 反例）、两套 Core 集成断言（`webhooks_emission` 与激活套件追加）、FAQ/站点深链修正。
- 证据：[`P3-T065.md`](../evidence/P3-T065.md)；门禁结果见该文件 §2。

## 代码与契约锚点

- 迁移：`backend/migrations/0005_outbound_webhooks.sql`（`core_capture_editorial_notification()`、激活深链）；
- Worker：`backend/internal/worker/publication_builds.go`、`webhook_expiry.go`、`webhook_channels.go`（`notificationTimeFormat`/`notificationTimePattern`）；
- 契约：`api/events/notification-event.schema.json`、`api/events/fixtures.json`、`scripts/core-events-contract.mjs`、`scripts/core-integration.mjs`（通知事件逐行校验块）；
- 测试：`backend/internal/server/webhooks_emission_integration_test.go`、`zz_publication_activation_integration_test.go`、`backend/internal/worker/webhook_db_test.go`。

## 非目标边界

- 不修改 KDoc/Publication/Search/MCP 冻结契约；不新增基础设施；
- 通知载荷只含元数据/摘要/深链，禁止正文、批注正文、Token、Cookie；
- 投递结果不反哺业务状态机。

## 若需复核 T065 的启动提示词（可复制）

```
复核 P3-T065（业务事件发射点与通知事件契约）：读 docs/issues/phase-3/P3-T065.md 与 docs/issues/evidence/P3-T065.md，核对迁移 0005 的 core_capture_editorial_notification、Worker publication_builds/webhook_expiry 发射点、notification-event.schema.json 与夹具/21 反例，以及 core-integration.mjs 通知事件校验块；重跑 pnpm core:integration 与 pnpm worker:smoke 确认退出码 0。只做复核，不扩展到 T066 及以后任务；报告偏差与需追认项。
```
