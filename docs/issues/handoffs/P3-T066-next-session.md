# P3-T066 下一会话交接 — Worker 独立投递循环（复核修复与收口）

## 进度摘要

- `P3-T064` / `P3-T065` 已 Done（`self_review_passed`，自审）：迁移 `0005`（146 表）、OpenAPI `0.98.0` / 290 操作、Core 18 操作、通知事件信封与发射点、两套 Core 集成断言均已落地，根级门禁全 `0`。
- `P3-T066` Worker 侧初版已提交（`29a2bada`）：投递循环、退避/死信、过期扫描、构建失败发射。**只读复核结论：主体机制成立，但有 3 条 P1 与若干 P2，当前不判 Done。**
- `P3-T067`（渠道适配器）同批复核：飞书签名实现正确（Issue 中「与 Spec 不同」的说法需更正）；Slack 成功判定、业务错误码分类与 SMTP SSRF 需修复。

## 代码与契约锚点

- 投递循环：`backend/internal/worker/webhook_deliveries.go`（`ProcessOne` claim/Record、保留期清理）、`backend/internal/worker/worker.go`（循环注册、连接池 `MaxConns`）；
- 渠道：`backend/internal/worker/webhook_channels.go`（`classifyTransportFailure`、`channelBusinessFailure`、`sendSMTPMessage`、`validateDeliveryTarget`、截断常量）；
- SSRF：`backend/internal/ai/ssrf.go`（`ValidateWebhookTargetURL`、`NewSSRFSafeHTTPClient`）；写入端 `backend/internal/core/webhook_validation.go`；
- 迁移：`backend/migrations/0005_outbound_webhooks.sql`（`webhook_deliveries`、`webhook_subscriptions`、`notification_smtp_settings`、退避/上限约束）；
- 测试：`backend/internal/worker/webhook_db_test.go`、`webhook_channels_test.go`；运行器 `scripts/core-integration.mjs`、`pnpm worker:smoke`。

## 必须修复（复核清单）

P1：
1. `sendSMTPMessage` 裸 `net.Dialer` 拨号，投递前未解析/校验 IP（Spec §7.3 双重 SSRF）。抽共享 `ai.DialContextSSRF`（DNS 解析 + 校验 + 固定 IP 拨号），SMTP 复用；环回仅在 `security='none'` 测试场景或显式开关放行。
2. SMTP 分支在 claim 事务持有连接时又经池取第二连接，`MaxConns` 未计 `WebhookConcurrency` → 池耗尽后投递停摆。改为用同一事务读取 SMTP 设置，或将 webhook 并发计入池上限并给读取单独超时。
3. `channelBusinessFailure` 把飞书 `code`/企微/钉钉 `errcode`/Slack `ok` 失败一律映射 `CHANNEL_RESPONSE_INVALID`（不可重试）；按渠道限流/认证/配置码分类，限流→`CHANNEL_RATE_LIMITED`。
4. Slack Incoming Webhook 真实成功响应为 HTTP 200 纯文本 `ok`，当前强制 JSON `ok:true` 会把成功判死。兼容纯文本 `ok`（大小写不敏感）并改测试。

P2：
5. 删除 `validateDeliveryTarget` 副本，`post` 统一调用 `ai.ValidateWebhookTargetURL`；DingTalk 发送前补空/畸形 target 预检。
6. 新增 `DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS` 配置（当前硬编码 8），用于缩短退避验证上限。
7. `emitSiteBuildFailedEvent` 失败会回滚 build `failed` 终态；按 Spec 改为只记日志/独立事务，不回滚业务终态。
8. shutdown 取消导致的 `context.Canceled` 不应计次重试；Send 返回取消时回滚/不 Record。
9. RCPT 收件人需 CR/LF 等控制字符校验；SMTP `Quit` 失败在 DATA 已接受后不应判整次失败。
10. 413 映射 `PAYLOAD_TOO_LARGE`；企微文本上限官方 2048 字节（Spec 现写 4096 字符），改按字节截断并记录 Spec 偏差。

## 非目标边界

- 不改 `0001`～`0004` 迁移；不新增外部依赖；不改 KDoc/Publication/Search/MCP 契约；
- 投递结果不反哺业务状态机；载荷仍只含元数据/摘要/深链；
- 不实现管理端 UI（`P3-T068`）与全栈验收（`P3-T069`）。

## 启动提示词（可复制）

```
完成 P3-T066 复核修复与收口：读 docs/issues/phase-3/P3-T066.md、docs/issues/handoffs/P3-T066-next-session.md 与 docs/design/outbound-webhooks-spec.md §5～§7。按交接清单修 webhook_channels.go / webhook_deliveries.go / worker.go / config.go / ai/ssrf.go：
1) 抽 ai.DialContextSSRF，SMTP 投递前解析并校验全部地址、固定 IP 拨号；security=none 仅环回测试或显式开关放行；
2) 消除 SMTP 在 claim 事务内二次取连接导致的池耗尽风险；
3) 渠道业务码分类（限流→RATE_LIMITED、认证→AUTH_FAILED、配置→CONFIG_INVALID），Slack 兼容纯文本 ok；
4) 统一 validateDeliveryTarget 到 ai.ValidateWebhookTargetURL；补 MAX_ATTEMPTS 配置；构建失败发射不回滚终态；shutdown 取消不计次；RCPT 控制字符校验；413→PAYLOAD_TOO_LARGE；企微 2048 字节截断。
补对应单测（Slack 纯文本 ok、限流码重试、SMTP SSRF 拒绝、测试投递一次失败即 dead、取消不计次）。运行 go test ./internal/worker、pnpm worker:smoke、pnpm db:constraints、pnpm db:smoke、pnpm lint、pnpm test、pnpm core:integration，记录退出码到 docs/issues/evidence/P3-T066.md；先标 Review 再自审，更新 Issue 记录与 registry（Done/self_review_passed/handoff），生成 P3-T067-next-session.md。仅本地提交，不 push、不合并 main。
```
