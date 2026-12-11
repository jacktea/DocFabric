# ADR-071 — Outbound Webhooks 与外部通知闭环

- Status: **Accepted**（2026-12-11 用户完成 4 项范围拍板并立项 `P3-E14`）
- Date: 2026-12-11
- Scope: 在 PostgreSQL Outbox 之上新增组织/项目双层 Webhook 订阅与投递体系（HMAC-SHA256 签名、指数退避重试、投递记录、一键测试），内置通用 Webhook、飞书、企微、钉钉、Slack 与 SMTP 邮件共 5 类渠道适配器，覆盖审核链路（提审/退回/批准）、批注 `@提及`、站点激活/失败与文档过期告警 4 类业务事件，并开放可选的全量原始事件（`core.change.v1`）订阅；新增前向迁移 `0005_outbound_webhooks.sql` 与 OpenAPI `0.98.0`，不引入新基础设施，不修改 KDoc / Publication / Search 契约。计划批次 `P3-E14`（`P3-T063`～`P3-T069`）。

---

## Context

`v1.1` 批次 A（`P3-E11`，SEO/301/AI-Ready）、批次 B（`P3-E12`，双端 MCP Server）与批次 C（`P3-E13`，Go CLI 与 CI/CD 集成）已完成并收口。三者把 DocFabric 从"写得好、能发布"推进到"搜得到、AI 读得准、Agent 接得进"，但**"变更推得出"仍然缺失**：Agent/CI 通过 MCP 或 CLI 推送草稿并提审之后，审核人只能在管理端登录后才知晓；批注 `@提及` 只有站内收件箱；站点激活/构建失败与文档过期也没有任何外发通道。

现有可复用底座（本 ADR 的决策依据）：

1. **事件账本已经存在**：`outbox_events` 承载全部业务事件，`core.change.v1` 由数据库行触发器 `core_capture_change()` 统一生成（`backend/migrations/0001_core.sql:495`、`:564-571`），并与不可变的 `core_change_audit` 通过 `event_id` 1:1 配对（`0001_core.sql:3264-3271`、`:7587-7596`）；组织级另有 `organization_change_outbox` + `organization_change_audit`（`0001_core.sql:3823-3843`）。
2. **Worker 已具备可靠消费管线**：`docfabric-worker` 以 `FOR UPDATE SKIP LOCKED` 领取事件、`attempts < MaxAttempts`（默认 5）后指数退避（`base << (attempts-1)`，shift 上限 16）、达到上限后原地死信（`backend/internal/worker/outbox.go:46-109`、`worker.go:227-236`、`config.go:14-22`）；handler 在 `backend/cmd/worker/main.go:128-139` 装配，未注册类型会进入重试而非静默丢弃（`worker.go:149-155`）。
3. **审核链路与激活链路的事件已经有触发器基础**：`document_revisions` / `document_editorial_decisions` / `document_variants`（`0001_core.sql:7081`、`:7086`、`:7096`）与 FAQ 对应表、`publication_activations`（`0001_core.sql:7166`）、`site_deactivations`（`0001_core.sql:7196`）都经 `z_core_change` 写 outbox + 审计。
4. **两处能力缺口必须补发射点**：Publication 构建**失败**只更新 `publication_builds` 终态与 `publication_build_inbox`，不写 outbox（`backend/internal/worker/publication_builds.go:187-208`）；文档过期/`needsReview` 是**纯读时派生**（`backend/internal/core/document_governance.go:53-79`），ADR-044 明确"no background job writes them"（`docs/adr/ADR-044-document-governance-metadata.md:17-18`），即不存在任何过期告警发射点与调度。
5. **安全原语已经存在**：密文封装 `ai.SealSecret` / `ai.OpenSecret`（AES-256-GCM、格式 `v1.<nonce>.<ct>`，`backend/internal/ai/secrets.go:20-73`）与掩码返回范式（`hasClientSecret: bool`，`core/identity.go:51-65`）；SSRF 防护已有 `validateRuntimeURLSSRF` / `validateResolvedIP` / `newSSRFSafeHTTPClient`（`backend/internal/core/site_runtimes.go:66-78`）。
6. **仓库内零 IM/SMTP 适配代码**：`backend/`、`apps/`、`packages/` 中不存在任何 SMTP、飞书、企微、钉钉、Slack 发送实现。

在 2026-12-11 的范围拍板中，用户明确确认四项决策：

1. **订阅层级**：Organization + Project 双层（组织级订阅覆盖全组织事件，项目级订阅单项目事件）。
2. **适配器范围**：首期即交付全量渠道 —— 通用 Webhook（HMAC 签名）+ 飞书 + 企微 + 钉钉 + Slack + SMTP 邮件。
3. **事件范围**：4 类业务事件（审核链路、批注 `@提及`、站点激活/失败、文档过期告警）+ 可选的全量原始事件订阅。
4. **分支与交付约束**：从 `main` 新建 `codex/v1.1-batch-d`，完成后仅本地提交，不 push、不自动合并 `main`；验收口径与批次 A/B/C 一致（两轮真实隔离全栈验收 + 全仓根级门禁）。

---

## Decision

### D1. 交付形态与不可破坏边界

1. **零新基础设施**：投递完全由 PostgreSQL（订阅/投递记录/分发触发器）与既有 `docfabric-worker` 承担，不引入 Kafka、Redis、RabbitMQ 或任何外部队列；部署拓扑维持 [ADR-054](ADR-054-console-embedding-and-deployment-packaging.md) 的 `docfabric-server` + `docfabric-worker` + `site-renderer` 三单元。
2. **严格前向迁移**：新增 `0005_outbound_webhooks.sql`，`0001`～`0004` 保持逐字节不变（仓库自 v1.0 起冻结 `0001_core.sql`，后续一律增量）。
3. **契约增量**：OpenAPI 升至 `0.98.0`，新增管理端订阅/投递/SMTP 操作；不修改既有操作的语义、参数或响应；KDoc、Publication、Search、MCP 契约零变更。
4. **通知不是权限旁路**：外发内容只包含事件类型、目标标识、标题、动作、操作者显示名与深链，**绝不投递** WorkingCopy/Revision 正文、批注正文、素材内容、Token/Cookie 或超出接收方既有权限的数据。订阅者能看到什么，只取决于其被授予的管理范围。
5. **投递不反向影响业务**：投递成功/失败/死信都不改变任何业务状态机（发布、审核、归档、权限），也不作为任何自动化动作的触发条件。

### D2. 订阅模型（Organization + Project 双层）

1. **作用域**：`webhook_subscriptions.project_id IS NULL` 表示组织级订阅，覆盖该组织下全部项目事件与组织范围事件；`project_id` 非空表示项目级订阅，仅覆盖该项目事件。
2. **权限**：组织级订阅与 SMTP 配置仅组织管理员（`organization_memberships.role = 'administrator'`）可读写；项目级订阅由项目管理员（沿用 `projectAdminGovernance` 口径，`backend/internal/core/projects.go:789-795`）或组织管理员读写；其他成员一律不可见。
3. **过滤**：每个订阅持有业务事件 kind 集合（`revision.submitted`、`revision.returned`、`revision.approved`、`annotation.mentioned`、`site.activated`、`site.build_failed`、`document.expiring`、`document.expired`）与 `rawEvents` 布尔（是否同时订阅 `core.change.v1` 全量原始事件）。创建时默认只勾选 4 类业务事件，`rawEvents` 默认关闭。
4. **不回溯**：新订阅只接收生效之后产生的事件；启用/禁用（`enabled`）作为显式开关，禁用期间的事件不补发。
5. **并发与幂等**：订阅资源带 `metadata_version` 强 ETag（`If-Match` 条件写、412 保留草稿）与 `Idempotency-Key` 幂等创建；删除是显式管理动作并写事务级审计，不做软删除。

### D3. 事件模型与发射点

1. **业务事件统一信封**：新增 `event_type = 'notification.event.v1'`，payload 固定为

   ```json
   {
     "kind": "revision.submitted",
     "organizationId": "org_...",
     "projectId": "prj_...",
     "target": { "kind": "document", "id": "doc_...", "locale": "zh-CN", "revision": 7 },
     "actor": { "userId": "usr_...", "displayName": "..." },
     "title": "...",
     "summary": "...",
     "occurredAt": "2026-12-11T09:00:00Z",
     "deepLink": "/projects/prj_.../spaces/.../documents/doc_...?revision=7"
   }
   ```

   `kind` 为封闭集合，新增 kind 必须走契约与 Spec 修订。
2. **发射点一律在业务事务内**，与现有 `z_core_change` 语义一致（触发器写 outbox，与业务写入同事务提交/回滚）：
   - **审核链路**：`document_editorial_decisions` / `faq_editorial_decisions` 的 `AFTER INSERT` 触发器按 `action` 映射 `revision.submitted` / `revision.returned` / `revision.approved`（不回读正文，只取决策行字段）；
   - **批注 `@提及`**：`document_annotation_mentions` 的 `AFTER INSERT` 触发器按被提及人逐条发射 `annotation.mentioned`（评论编辑重算提及只对**新增**提及行发射）；
   - **站点激活**：`publication_activations` 的 `AFTER INSERT` 触发器发射 `site.activated`；
   - **站点构建失败**：`docfabric-worker` 在 `publication_builds` 终态 `failed` 收尾时（`worker/publication_builds.go:187-208`）补写一条 outbox 事件 `site.build_failed`（本批次新增发射点）；
   - **文档过期告警**：Worker 新增每日治理扫描（沿用 `analytics.RunRetention` 的"启动即跑 + ticker"范式，`cmd/worker/main.go:180-182`），按 `documents.review_date` / `expiration_date` 发射 `document.expiring`（进入告警窗口一次）与 `document.expired`（跨过到期日一次）；事件 ID 由 `(documentId, kind)` 稳定派生并在插入时 `ON CONFLICT DO NOTHING`，**保证幂等、不重复告警**（本批次新增发射点）。
3. **可选全量原始订阅**：`rawEvents = true` 的订阅额外接收全部 `core.change.v1` 行——与 Worker 消费的是同一份 outbox 信封（`api/events/change.schema.json`），只含元数据与版本号，不含正文快照。
4. **零订阅零开销**：没有匹配订阅时，分发不产生任何 `webhook_deliveries` 行；过期扫描在无相关订阅时不发射事件。

### D4. 分发与投递语义

1. **同事务分发（fan-out）**：`outbox_events` 的 `AFTER INSERT` 触发器按订阅作用域与过滤条件，在同一事务内为每个匹配订阅插入一条 `webhook_deliveries`；`UNIQUE (subscription_id, event_id)` 保证恰好一次分发。Core 请求路径内**不做任何网络调用**。
2. **Worker 独立投递循环**：投递领取与重试独立于既有 outbox 消费（`FOR UPDATE SKIP LOCKED`、每订阅串行、跨订阅并发），与 outbox 的 `MaxAttempts=5` 策略解耦。
3. **至少一次 + 消费端幂等**：请求携带 `X-DocFabric-Delivery`（投递 ID）与 `X-DocFabric-Event`；消费端可据此去重。DocFabric 不承诺恰好一次。
4. **重试策略**：网络错误、`408/425/429`、`5xx` 与渠道限流按指数退避重试，退避序列 `30s, 2m, 10m, 30m, 2h, 6h, 12h, 24h`（最多 8 次尝试），终态 `dead`；`4xx`（除上述）判定为配置/鉴权错误，不重试、直接终态。
5. **投递记录**：保存状态、尝试次数、HTTP 状态、耗时、渠道错误码与**脱敏**错误摘要（不含 secret、URL 敏感查询参数与响应正文全文）；默认保留 30 天，由 Worker 定时清理（保留期可经环境变量调整）。
6. **一键测试**：向指定订阅发送合成事件（`is_test = true`），只投递一次、不重试、不进入正式告警统计；测试与正式投递共用同一 SSRF 校验与签名/模板逻辑。

### D5. 渠道适配器（首期全量 5 类）

1. **通用 Webhook**：`POST` 订阅的目标 URL，JSON 信封含 `version` / `event` / `deliveryId` / `subscriptionId` / `occurredAt` / `payload`；签名头：

   ```text
   X-DocFabric-Signature: sha256=<hex>
   X-DocFabric-Signature-Version: v1
   X-DocFabric-Timestamp: <unix 秒>
   X-DocFabric-Delivery: <deliveryId>
   X-DocFabric-Event: <kind>
   ```

   签名内容为 `<timestamp>.<原始请求体>` 的 HMAC-SHA256（密钥为该订阅的签名 secret），防重放窗口由消费端校验。
2. **飞书 / 企微 / 钉钉 / Slack**：群机器人 URL 直投，按各渠道原生协议渲染受控文案 —— 飞书 `text`/卡片（可选加签：签名串作 HMAC key、消息为空）、企微 `text`/`markdown`、钉钉 `markdown` + 加签（`timestamp + "\n" + secret` 的 HMAC-SHA256 → base64 → urlencode）、Slack `text`（mrkdwn）；所有渠道对正文做长度上限截断并保留深链。
3. **SMTP 邮件**：组织级 1:1 邮件服务器配置（主机、端口、用户名、密文密码、发件人、加密方式），订阅配置收件人列表；主题与正文由事件摘要渲染；发送使用 Go 标准库 `net/smtp` 与 `crypto/tls`，**零新增 Go 依赖**。
4. **失败分类**：适配器统一把失败映射为封闭错误码（`CHANNEL_CONFIG_INVALID`、`CHANNEL_AUTH_FAILED`、`CHANNEL_RATE_LIMITED`、`CHANNEL_UNAVAILABLE`、`CHANNEL_RESPONSE_INVALID`、`SSRF_BLOCKED`），并据此决定是否重试。
5. **渠道无状态**：适配器不缓存渠道令牌、不做渠道侧配置探测写入、不代用户调用其他第三方 API。

### D6. 安全、权限与审计

1. **密文存储**：Webhook 签名 secret、钉钉/飞书加签 secret 与 SMTP 密码只以密文存储，复用 AES-256-GCM `v1.<nonce>.<ct>` 范式；**为通知域引入独立 AAD**（不复用 `docfabric-oidc-v1`），列上沿用 `^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$` 正则约束。
2. **一次性明文**：创建或轮换 secret 时仅在该次响应返回明文，之后所有读取只返回掩码与 `hasSecret` / `secretPrefix`。
3. **SSRF 防护**：写入时按既有 `validateRuntimeURLSSRF` 语义校验目标 URL（绝对 `http(s)`、拒绝 userinfo/敏感 query、禁止环回/私网/链路本地/云元数据地址）；投递时使用 SSRF-safe 客户端（DNS 解析后二次校验、拒绝重定向、超时上限）。自托管内网 IM 网关场景沿用既有 `ALLOW_LOOPBACK` 类开关，默认关闭。
4. **审计**：订阅创建/更新/删除/轮换 secret/一键测试，以及 SMTP 配置变更，全部写事务级审计 —— 项目级走 `core_change_audit` 配对语义，组织级扩展 `organization_change_audit` 的 operation 白名单（迁移 `0005` 内完成约束更新）；审计不含 secret 明文。
5. **管理端可见性**：投递记录的组织范围与订阅作用域一致；成员（非管理员）不可见订阅、投递记录与 SMTP 配置的敏感字段；目标 URL 在列表响应中按其权限决定是否脱敏展示。

### D7. 备选方案与否决记录

1. **引入外部消息队列（Kafka / Redis Streams）**：否决。违背"零额外基础设施优先"；PostgreSQL outbox + Worker 已能覆盖当前吞吐。
2. **在 Core 请求路径内同步投递**：否决。会把网络延迟与第三方故障耦合进业务写入，并放大 SSRF 暴露面。
3. **Worker watermark 扫描式分发（替代触发器 fan-out）**：否决作为主方案。长事务提交顺序会造成 `(occurred_at, id)` 水位漏发或重复分发，需要额外安全窗口与去重复杂度；同事务触发器 + 唯一键幂等更简单可靠。
4. **只做通用 Webhook，IM/邮件后置**：否决。用户已拍板首期全量 5 类渠道；逐步交付会让"通知闭环"在真实团队里不可用。
5. **重复实现站内通知中心**：否决。站内已有批注收件箱（`document_annotation_mentions` 读时派生），本批次只做**外发**通道。
6. **提供历史事件重放/DLQ 重放管理**：暂缓。本期只做失败记录可见与一键测试；批量重放归 `v1.2` 运维控制面 Roadmap。
7. **把投递结果反馈进业务状态机**（例如失败自动回滚激活）：否决。通知是旁路观测，不参与业务裁决。
8. **订阅者直接接收文档正文或修订快照**：否决。会造成权限旁路与内容泄露；通知只投递摘要与深链。

### D8. 管理端交付

1. **组织设置新增「通知与 Webhooks」**：SMTP 服务器配置（含密码一次性写入与掩码）、组织级订阅列表与编辑（渠道、目标、事件过滤、启用开关、secret 轮换）、投递记录（按状态/渠道筛选）与一键测试。
2. **项目设置新增「通知」**：项目级订阅与投递记录，权限跟随项目管理员。
3. **交互与状态**：复用既有 shadcn/ui 组件与服务层范式（强 ETag 412 `RESOURCE_CONFLICT` 保留草稿并确认重载、既有通用问题码映射、归档 Project 只读冻结），加载/空/错/鉴权状态与 1440/390 明暗双模式 axe AA 必须通过验收。

---

## Consequences

- **正向收益**：Agent/CI 经 MCP 或 CLI 推送草稿并提审后，审核人可在飞书/企微/钉钉/Slack/邮件中即时收到通知并直达审阅页；站点构建失败与文档过期告警不再依赖人工巡检；企业可订阅原始 `core.change.v1` 事件流接入自有系统。全程零新基础设施、零新 Go 依赖、零正文外泄。
- **回归边界**：
  - 分发与投递**绝不**修改任何业务状态（发布状态、审核状态、Revision、WorkingCopy 版本、权限代数）；
  - 受限内容不得外发：验收必须证明通知载荷无正文、无批注正文、无 Token、无素材 URL；原始订阅只含 outbox 信封；
  - 迁移 `0005` 必须保持 `0001`～`0004` 逐字节不变，`0004 → 0005` 存量升级零漂移（既有表逐字节一致、零合成审计行）；
  - 根级门禁保持退出码 `0`，`core:integration` 新增操作零豁免，`db:smoke` 的迁移/表数量期望同步更新。
- **维护成本**：新增 3 张表、1 个分发触发器函数、1 个投递循环与 5 个适配器；契约新增操作需与 `api/fixtures` 与 codegen 保持同步；渠道协议（钉钉/飞书/企微/Slack 群机器人）随第三方演进可能变化，适配器需保持"协议变更只影响适配器层"的边界。

---

## Follow-ups

- 功能规格：[outbound-webhooks-spec.md](../design/outbound-webhooks-spec.md)
- 实施计划：[outbound-webhooks-plan.md](../plans/outbound-webhooks-plan.md)
- 任务拆解：`P3-E14`（[P3-T063](../issues/phase-3/P3-T063.md) ～ [P3-T069](../issues/phase-3/P3-T069.md)）
- 首项就绪交接：[P3-T063-next-session.md](../issues/handoffs/P3-T063-next-session.md)
