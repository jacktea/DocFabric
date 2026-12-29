# DocFabric Outbound Webhooks 与外部通知闭环功能规格（`P3-E14`）

- Status: **Frozen — 实施中**（2026-12-11 用户完成 4 项范围拍板并冻结；`P3-T063`～`P3-T069` 逐项交付）
- ADR: [ADR-071](../adr/ADR-071-outbound-webhooks-and-notifications.md)
- Scope: 组织/项目双层 Webhook 订阅、同事务分发、独立投递循环与指数退避重试、投递记录、一键测试、5 类渠道适配器（通用 Webhook / 飞书 / 企微 / 钉钉 / Slack / SMTP），覆盖 8 类业务事件与可选全量 `core.change.v1` 原始事件订阅。基线为 OpenAPI `0.97.0` / 272 操作 / 迁移 `0001`～`0004` / 142 表；本批次交付 OpenAPI `0.98.0` / 290 操作与迁移 `0005` / 146 表（订阅、投递记录、SMTP 配置 3 张业务表 + 1 张幂等创建请求表，见 §1.6）。

---

## 1. 领域模型与迁移 `0005`

### 1.1 `webhook_subscriptions`

| 列 | 类型 | 约束 |
| --- | --- | --- |
| `id` | `core_id` | 主键，`whs_...` 前缀短 ID |
| `organization_id` | `core_id` | `NOT NULL`，`REFERENCES organizations` `ON DELETE CASCADE` |
| `project_id` | `core_id` | 可空；`NULL` = 组织级订阅，非空 = 项目级订阅；复合外键保证项目属于同一组织 |
| `name` | `text` | `NOT NULL`，长度 1～120 |
| `channel` | `text` | `NOT NULL`，`CHECK IN ('webhook','feishu','wecom','dingtalk','slack','smtp')` |
| `target_url` | `text` | 可空；非 `smtp` 渠道必填，长度 8～2048，写入时通过 SSRF 校验（§7.3） |
| `recipients` | `text[]` | 可空；`smtp` 渠道必填（1～20 个地址，单地址 ≤ 320） |
| `event_filters` | `jsonb` | `NOT NULL`，`{"business": ["<kind>", ...], "raw": <bool>}`；`business` 必须为 §3.1 封闭集合的子集，`raw` 布尔 |
| `secret_encrypted` | `text` | 可空；密文，正则 `^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$` |
| `secret_prefix` | `text` | 可空；掩码展示用（前 6 位） |
| `enabled` | `boolean` | `NOT NULL DEFAULT true` |
| `metadata_version` | `core_token` | `NOT NULL`，强 ETag 源 |
| `created_by_user_id` | `core_id` | `NOT NULL`，`REFERENCES users` |
| `created_at` / `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` |

约束：`CHECK ((channel = 'smtp') = (recipients IS NOT NULL))`；`CHECK ((channel = 'smtp') = (target_url IS NULL))`；secret 与渠道的对应关系由 Core 校验（`webhook` 渠道必填 secret；`feishu`/`wecom`/`dingtalk` 可选；`slack`/`smtp` 禁止）。

### 1.2 `webhook_deliveries`

| 列 | 类型 | 约束 |
| --- | --- | --- |
| `id` | `core_id` | 主键，`whd_...` 前缀短 ID |
| `subscription_id` | `core_id` | `NOT NULL`，`REFERENCES webhook_subscriptions` `ON DELETE CASCADE` |
| `organization_id` | `core_id` | `NOT NULL` |
| `project_id` | `core_id` | 可空（组织级订阅的投递） |
| `event_id` | `core_id` | 可空，`REFERENCES outbox_events(id)`；合成测试投递为 `NULL` |
| `event_type` | `text` | `NOT NULL`，`'notification.event.v1'` 或 `'core.change.v1'` |
| `event_kind` | `text` | 可空；业务事件 kind（原始事件为 `NULL`） |
| `payload` | `jsonb` | `NOT NULL`；投递快照（发送信封的 `payload` 部分） |
| `state` | `text` | `NOT NULL DEFAULT 'pending'`，`CHECK IN ('pending','succeeded','dead')` |
| `attempts` | `int` | `NOT NULL DEFAULT 0`，`>= 0` |
| `max_attempts` | `int` | `NOT NULL DEFAULT 8` |
| `available_at` | `timestamptz` | `NOT NULL DEFAULT now()`（下次可投递时间） |
| `last_attempt_at` / `completed_at` | `timestamptz` | 可空 |
| `response_status` | `int` | 可空，HTTP 状态码 |
| `error_code` | `text` | 可空，§6.4 封闭错误码 |
| `error_message` | `text` | 可空，脱敏摘要，长度 ≤ 1000 |
| `duration_ms` | `int` | 可空 |
| `is_test` | `boolean` | `NOT NULL DEFAULT false` |
| `triggered_by_user_id` | `core_id` | 可空（测试投递发起人） |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` |

约束与索引：`UNIQUE (subscription_id, event_id)`（分发幂等；`event_id IS NULL` 的测试投递不受唯一限制）；索引 `(state, available_at)`、`(subscription_id, created_at DESC)`、`(organization_id, created_at DESC, id)`、`(project_id, created_at DESC)`。

### 1.3 `notification_smtp_settings`

组织级 1:1：`organization_id` 主键 `REFERENCES organizations ON DELETE CASCADE`；`host`（1～255）、`port`（1～65535）、`username`（≤255，可空）、`password_encrypted`（可空，与 `username` 同时存在或同时为空）、`from_address`（3～320，必须含 `@`）、`from_name`（≤120，可空）、`security`（`CHECK IN ('starttls','tls','none')`）、`enabled`（`NOT NULL DEFAULT false`）、`metadata_version`、`created_at` / `updated_at`。

缺行时读取返回权威默认值（`enabled=false`、`port=587`、`security='starttls'`、无凭据、`host=''`），首次 `PUT` 落行；`PUT` 为整体替换：`host`/`port`/`fromAddress`/`security`/`enabled` 必填，`username` 与 `password` 是成对凭据 —— 省略 `password` 保留已存密码、显式 `null` 清除；`username` 为显式 `null` 时清除整个凭据对（此时 `password` 必须省略或为 `null`），只给其一为 `422 VALIDATION_FAILED`（`pointer=/password`）。主机名不区分大小写并按小写存储；`host` 与 `targetUrl` 一样在写入时通过 SSRF 校验（§7.3，`pointer=/host`）。`channel='smtp'` 的订阅在创建或由停用改为启用时校验 `enabled=true`，否则 `422 VALIDATION_FAILED`（`pointer=/smtp`）；停用状态下可以创建或保留 `smtp` 订阅。项目级 `smtp` 订阅使用所属组织的这一份配置。

### 1.6 `webhook_subscription_create_requests`

订阅创建的幂等意图（§4.2 第 3 条）：主键 `(principal_id, organization_id, request_key)`，另存请求指纹 `fingerprint`、所创建的 `subscription_id` 与 `completed_at`（24 小时有效）。同一 principal 在同一组织内一个键只代表一个意图，跨范围（组织级/项目级）复用同一键同样按 `409 IDEMPOTENCY_KEY_REUSED` 处理。`subscription_id` 以 `ON DELETE CASCADE` 指向订阅，订阅删除后其创建意图随之消失，此后重放同一请求视为新的创建。表中不存 secret：重放时在进程内解密订阅的当前签名密钥返回，不落明文。

### 1.4 分发触发器

`outbox_events` 新增 `AFTER INSERT` 触发器 `z_webhook_fanout` → 函数 `webhook_fanout()`：

1. 以 `NEW.project_id` 关联 `projects.organization_id` 得到事件所属组织；
2. 匹配 `enabled = true` 且满足以下任一作用域的订阅：组织级（`s.project_id IS NULL AND s.organization_id = 事件组织`）或项目级（`s.project_id = NEW.project_id`）；
3. 过滤匹配：业务事件 `NEW.event_type = 'notification.event.v1' AND NEW.payload->>'kind' = ANY(business)`；原始事件 `NEW.event_type = 'core.change.v1' AND (event_filters->>'raw')::boolean IS TRUE`；
4. 为每个匹配订阅插入 `webhook_deliveries`（`state='pending'`、`event_id=NEW.id`、`payload` 取事件信封的 `payload`），`ON CONFLICT (subscription_id, event_id) DO NOTHING`。

插入时即带 `processed_at` 的账本行（§1.5 的审计行）不是可观察流的一部分：分发触发器对其直接返回，原始订阅也收不到订阅/SMTP 配置自身的变更。

触发器不在 `outbox_events` 上产生新事件，不递归；`0001`～`0004` 逐字节不变。

### 1.5 业务事件发射触发器与配对审计触发器

| 触发器 | 源表 | 行为 |
| --- | --- | --- |
| `z_notify_editorial_documents` / `z_notify_editorial_faqs` | `document_editorial_decisions` / `faq_editorial_decisions`（`AFTER INSERT`） | `action IN ('submit','approve','return')` 映射 `revision.submitted` / `revision.approved` / `revision.returned`；标题取同 Locale 的工作副本（Document 取 `document_working_copies.title`，FAQ 取 `faq_working_copies.question`）；深链是控制台实际解析的路由：Document 审阅页 `/projects/{projectId}/spaces/{spaceId}/docs/{documentId}/review?locale={locale}`，FAQ 编辑器 `/projects/{projectId}/faq?faqId={faqId}&locale={locale}`（P3-T065 修正：此前 FAQ 误用 Document 深链）；摘要形如 `<操作者显示名> 提交审阅：<标题>`，不携带退回理由 |
| `z_notify_annotation_mentions` | `document_annotation_mentions`（`AFTER INSERT`） | 每个新增提及一行 `annotation.mentioned`（评论编辑重算只对新增行发射）；标题取项目默认 Locale 优先的工作副本标题；不携带批注正文；深链为 Document 深链 `/projects/{projectId}/documents/{documentId}` |
| `z_notify_publication_activations` | `publication_activations`（`AFTER INSERT`） | `site.activated`（`mode='automatic'` 的摘要体现自动激活）；标题取 `sites.draft->>'name'`；深链 `/projects/{projectId}/sites?siteId={siteId}&siteTab=publications` |
| `z_webhook_audit_subscriptions` / `z_webhook_audit_deliveries` / `z_webhook_audit_smtp` | `webhook_subscriptions`（INSERT/UPDATE/DELETE）、`webhook_deliveries`（INSERT，仅 `is_test`）、`notification_smtp_settings`（INSERT/UPDATE） | 事务级配对审计，操作名来自请求上下文（`docfabric.operation`）。项目范围写一条标准 `core.change.v1` 信封到 `outbox_events`（`aggregate_id` = 订阅 ID，`target.kind='webhook_subscription'`，`target.id` = 订阅 ID，测试投递另带 `target.relatedId` = 投递 ID，`versions.metadataVersion` = 变更后的订阅版本；插入时即带 `processed_at`，Worker 不领取、不分发）＋ `core_change_audit`；组织范围写一条 `core.notification-settings.change.v1` 到 `organization_change_outbox` ＋ `organization_change_audit`（operation 白名单已扩展，信封另带可选 `subscriptionId`）。信封只含标识、操作者、操作名、变更类型与版本号，不含目标 URL、收件人或密钥。无请求上下文的写入（运维 SQL、迁移重放）与由其他实体的操作级联而来的变更不产生审计行（与 `z_core_change` 约定一致）；通知类操作若改动了与其不相称的行，事务中止而不是被归因到该操作 |

事件统一经 `core_insert_notification_event()` 构造信封（`kind/organizationId/projectId/target/actor/title/summary/occurredAt/deepLink`），只写元数据、标题与深链，绝不写正文、批注正文或凭据。`notification.event.v1` 与 `core.change.v1`、`transfer.job.v1` 等一样是 `outbox_events` 的独立事件类型：分发在插入事务内完成，Worker 为其注册的处理器只做确认，不参与 `core.change.v1` 的消费与配对审计断言。

---

## 2. 事件信封与投递信封

### 2.1 业务事件 `notification.event.v1`

```json
{
  "kind": "revision.submitted",
  "organizationId": "org_...",
  "projectId": "prj_...",
  "target": { "kind": "document", "id": "doc_...", "locale": "zh-CN", "revision": 7 },
  "actor": { "userId": "usr_...", "displayName": "张三" },
  "title": "快速开始",
  "summary": "张三 提交审阅：快速开始",
  "occurredAt": "2026-12-11T09:00:00.123456Z",
  "deepLink": "/projects/prj_.../spaces/space_.../docs/doc_.../review?locale=zh-CN"
}
```

- 正式契约是 `api/events/notification-event.schema.json`（封闭对象，`additionalProperties: false`）：`kind` 为 §3.1 的 8 个封闭取值；`projectId` 必填（所有发射点都是项目范围）；`occurredAt` 固定 6 位小数的 UTC（与 `outbox_events.occurred_at` 列逐字一致）；`title` ≤ 300、`summary` ≤ 500；`deepLink` 是以 `/` 开头、后接非 `/` 非 `\` 字符的控制台相对路径。
- `target.kind` ∈ `document` / `faq` / `site` / `publication`；`target.revision`、`target.locale` 可空。
- 合成测试事件（`POST .../tests` 入队的投递所携带的 `payload`）沿用本信封，但 `kind='subscription.test'`、`target={kind:'subscription', id:<订阅 ID>}`、`title` 为订阅名、`actor` 为发起人、`deepLink` 为所属范围的通知页（`/org/notifications` 或 `/projects/{id}/notifications`）。它只存在于该条 `webhook_deliveries.payload`，不写入 `outbox_events`，不属于 §3.1 的业务 kind，不能被 `eventFilters.business` 选中。
- `title` ≤ 300；`summary` ≤ 500；`deepLink` 为控制台相对路径（不含 host），渲染时按组织配置或用户既定域名补全；缺失时渠道降级为纯文案。
- 信封**绝不**包含正文、批注正文、素材 URL、Token、邮箱等敏感字段；`actor.displayName` 是唯一个人信息字段。

### 2.2 投递信封（通用 Webhook）

```json
{
  "version": 1,
  "deliveryId": "whd_...",
  "event": "notification.event.v1",
  "eventKind": "revision.submitted",
  "subscriptionId": "whs_...",
  "occurredAt": "2026-12-11T09:00:00Z",
  "payload": { "...": "§2.1 信封，测试投递为合成事件" }
}
```

原始事件订阅（`rawEvents`）的 `event` 为 `core.change.v1`、`eventKind` 为 `null`，`payload` 为 outbox 信封（`api/events/change.schema.json` 的字段集合），不含正文快照。

---

## 3. 事件目录与发射点

### 3.1 业务事件 kind（封闭集合）

| kind | 触发 | 发射点 |
| --- | --- | --- |
| `revision.submitted` | Document/FAQ 提审 | `document_editorial_decisions` / `faq_editorial_decisions` `AFTER INSERT` 触发器，`action='submit'` |
| `revision.returned` | 退回 | 同上，`action='return'` |
| `revision.approved` | 批准 | 同上，`action='approve'` |
| `annotation.mentioned` | 批注新增 `@提及` | `document_annotation_mentions` `AFTER INSERT` 触发器（评论编辑重算只对新增提及行发射） |
| `site.activated` | 站点激活（含自动激活） | `publication_activations` `AFTER INSERT` 触发器 |
| `site.build_failed` | 候选构建失败 | Worker `publication_builds` 终态收尾（新增发射点）；`target.kind='publication'`、`target.id` = 构建所属 Publication，`aggregate_id` = 站点 ID，`actor` = 构建创建人，摘要固定「站点构建失败」，深链 `/projects/{projectId}/sites?siteId={siteId}&siteTab=publications` |
| `document.expiring` | 进入过期告警窗口（默认 30 天） | Worker 每日治理扫描（新增发射点，幂等） |
| `document.expired` | 跨过 `expiration_date` | 同上；`target.kind='document'`，深链 `/projects/{projectId}/documents/{documentId}` |

- 归档类动作（`action='archive'`）与停用不产生业务事件（保持 4 类范围）。
- 发射统一写入 `outbox_events`：触发器路径与业务写入同事务；Worker 路径（`site.build_failed`、`document.*`）为独立事务，失败只记日志不回滚业务终态。
- 过期扫描的 `document.expiring` / `document.expired` 事件 ID 使用确定性字符串 `expiry_<documentId>_<expiring|expired>`（可读、稳定、满足 `core_id` 约束），插入 `ON CONFLICT (id) DO NOTHING` 保证**跨天重复扫描不重复告警**；无订阅关注这两类事件时不发射。
- 过期扫描间隔默认 24h，环境变量 `DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL`；告警窗口默认 30 天，`DOCFABRIC_WORKER_EXPIRY_WINDOW_DAYS`。

### 3.2 原始事件订阅

`event_filters.raw = true` 时，订阅接收全部 `core.change.v1` 行（与 Worker 消费者同一信封）。原始订阅不改变 Worker 既有消费语义，也不要求事件注册新 handler。`notification.event.v1` 行只按 `business` 过滤匹配，`raw` 与否不影响；反过来 `core.change.v1` 行只匹配 `raw=true` 的订阅。

---

## 4. 管理端契约（OpenAPI 0.98.0 / 290 操作）

### 4.1 操作清单（18 项新增）

| # | operationId | 方法与路径 |
| --- | --- | --- |
| 1 | `listOrganizationWebhookSubscriptions` | `GET /organizations/{organizationId}/webhook-subscriptions` |
| 2 | `createOrganizationWebhookSubscription` | `POST /organizations/{organizationId}/webhook-subscriptions` |
| 3 | `getOrganizationWebhookSubscription` | `GET /organizations/{organizationId}/webhook-subscriptions/{subscriptionId}` |
| 4 | `updateOrganizationWebhookSubscription` | `PATCH /organizations/{organizationId}/webhook-subscriptions/{subscriptionId}` |
| 5 | `deleteOrganizationWebhookSubscription` | `DELETE /organizations/{organizationId}/webhook-subscriptions/{subscriptionId}` |
| 6 | `rotateOrganizationWebhookSecret` | `POST /organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations` |
| 7 | `testOrganizationWebhookSubscription` | `POST /organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests` |
| 8 | `listOrganizationWebhookDeliveries` | `GET /organizations/{organizationId}/webhook-deliveries` |
| 9 | `getOrganizationNotificationSmtpSettings` | `GET /organizations/{organizationId}/notification-smtp-settings` |
| 10 | `updateOrganizationNotificationSmtpSettings` | `PUT /organizations/{organizationId}/notification-smtp-settings` |
| 11 | `listProjectWebhookSubscriptions` | `GET /projects/{projectId}/webhook-subscriptions` |
| 12 | `createProjectWebhookSubscription` | `POST /projects/{projectId}/webhook-subscriptions` |
| 13 | `getProjectWebhookSubscription` | `GET /projects/{projectId}/webhook-subscriptions/{subscriptionId}` |
| 14 | `updateProjectWebhookSubscription` | `PATCH /projects/{projectId}/webhook-subscriptions/{subscriptionId}` |
| 15 | `deleteProjectWebhookSubscription` | `DELETE /projects/{projectId}/webhook-subscriptions/{subscriptionId}` |
| 16 | `rotateProjectWebhookSecret` | `POST /projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations` |
| 17 | `testProjectWebhookSubscription` | `POST /projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests` |
| 18 | `listProjectWebhookDeliveries` | `GET /projects/{projectId}/webhook-deliveries` |

### 4.2 约定

1. **分页**：列表统一 `cursor` + `limit`（复用 `Cursor` / `Limit` 参数），返回 `{items, nextCursor}`。订阅列表按订阅 ID 升序；投递记录按 `createdAt DESC, deliveryId DESC`（最新在前）。游标为不透明键集令牌，绑定产生它的用户、范围、`limit`（投递记录还绑定筛选条件）：换用户、换范围、换 `limit` 或换筛选即为 `400 INVALID_CURSOR`。
2. **并发**：`PATCH`（订阅更新）必须携带强 `If-Match`（缺失 `428`、格式非法 `400 MALFORMED_REQUEST`、不匹配 `412 RESOURCE_CONFLICT`），响应返回新的 `metadataVersion` 作为 ETag。创建（`POST`）与 SMTP `PUT` 不要求 `If-Match`（无既有版本基线可校验），也不声明 `412`。
3. **幂等**：订阅创建 `POST` 携带 `Idempotency-Key`（缺失 `400 MALFORMED_REQUEST`；键复用为 `409 IDEMPOTENCY_KEY_REUSED`；相同请求重放返回 `201` 与同一订阅及其当前签名密钥，意图保存 24 小时，见 §1.6）。`POST .../tests`、`POST .../secret-rotations` 与 SMTP `PUT` 不声明幂等键（重复调用分别返回新的测试投递、新的 secret 与覆盖写）。
4. **secret 一次性**：`create`/`rotate` 响应包含明文 `secret`；此后所有读取只返回 `secretPrefix` 与 `hasSecret`，响应中永不含密文。`rotate` 只对持有签名密钥的渠道有意义：`slack`/`smtp` 为 `422`（`pointer=/channel`），IM 渠道即使创建时未给 secret 也可以轮换出一把。
5. **权限**：组织范围操作要求组织管理员；项目范围操作要求项目管理员或组织管理员；无权限 `403 FORBIDDEN`（不泄露对象是否存在）。跨组织/跨项目读取同样按 `404 NOT_FOUND` 掩码：调用人看不到的项目或组织一律 `404`，看得到但非管理员为 `403`；订阅只能通过自己的范围读取（组织级订阅经项目路径、项目级订阅经组织路径均为 `404`）。
6. **归档冻结**：归档 Project 下所有写操作 `409 ARCHIVED`（创建、更新、删除、轮换、测试），读取保留只读可见。Organization 无归档状态（本批次不引入）；组织范围订阅在组织失去管理员或删除时随 `ON DELETE CASCADE` 清理。
7. **PATCH 语义**：`channel` 与签名密钥不可变（出现即 `422`）；`name`、`enabled`、`eventFilters` 可改，`targetUrl` 与 `recipients` 按各自的创建规则整体替换（非 `smtp` 渠道改 `recipients`、`smtp` 渠道改 `targetUrl` 为 `422`）。请求体至少一个成员（空对象 `422`）。与当前值完全相同的 PATCH 返回 `200` 并保留原 `metadataVersion`，不写审计行。删除是硬删除，订阅的投递记录与创建意图随之级联删除，账本中的审计行保留。
8. **错误口径**（与冻结契约一致，均为既有通用问题码，便于管理端统一映射）：
   - `400 MALFORMED_REQUEST`：查询参数不在允许集合、`limit` 越界、投递记录的 `state`/`channel`/`subscriptionId` 取值非法、无体 `POST` 带了请求体；
   - `400 INVALID_CURSOR`：游标不可解析，或与用户/范围/`limit`/筛选不匹配；
   - `401 UNAUTHENTICATED` / `403 FORBIDDEN`；
   - `404 NOT_FOUND`：组织、项目、订阅或 SMTP 资源不存在（含跨范围掩码）；
   - `409 ARCHIVED` / `409 IDEMPOTENCY_KEY_REUSED` / `409 IDEMPOTENCY_IN_PROGRESS`；
   - `412 RESOURCE_CONFLICT`：`If-Match` 元数据基线过期（仅 PATCH）；
   - `422 VALIDATION_FAILED`：字段级校验失败，`pointer` 区分具体原因 —— `/targetUrl`（非绝对 http(s)、长度越界、含 userinfo/fragment 或 SSRF 策略拒绝）、`/recipients`（数量或地址形态非法）、`/channel`（渠道与渠道能力不匹配，如在 `slack`/`smtp` 上轮换）、`/smtp`（`channel='smtp'` 但组织未配置或未启用）、`/secret`（渠道不允许或缺少签名密钥）、`/host`（SMTP 主机被 SSRF 策略拒绝）、`/password`（凭据对不成对）；请求体出现未知成员时 `pointer` 为空串；
   - `428 PRECONDITION_REQUIRED`：PATCH 缺少 `If-Match`。
9. **测试语义**：`POST .../tests` 同步只做校验与入队，返回 `202 {deliveryId, state}`；结果经投递记录查询（`isTest=true`、`eventKind='subscription.test'`），不重试。每次调用各入队一条。

---

## 5. 分发与投递

### 5.1 分发（同事务 fan-out）

- §1.4 触发器在业务事务内为匹配订阅创建 `pending` 投递记录；测试投递由 API 直接插入（`is_test=true`、`event_id=NULL`、`max_attempts=1`、`event_kind='subscription.test'`、`triggered_by_user_id` = 发起人、`project_id` 为项目级订阅所属项目），并在同一事务写入一条 `notification-subscription-test` 配对审计（§1.5）。
- 投递记录 `payload` 为事件信封快照，创建后不可变（投递尝试只更新状态列）。

### 5.2 投递循环

1. Worker 新增投递循环：`SELECT ... FROM webhook_deliveries WHERE state='pending' AND available_at <= clock_timestamp() AND attempts < max_attempts ORDER BY available_at, id FOR UPDATE SKIP LOCKED LIMIT n`；同一订阅串行、跨订阅并发（并发默认 4）。
2. 每个投递按 `subscription.channel` 选择适配器；成功（渠道适配器判定 2xx 且响应可解析）→ `state='succeeded'`、`completed_at=now()`；失败 → `attempts+1`、写 `response_status`/`error_code`/`error_message`/`duration_ms`，按 §5.3 决定重试或 `dead`。
3. `attempts` 达到 `max_attempts` 或命中"不重试"错误 → `state='dead'`、`completed_at=now()`，保留记录供管理端查看。

### 5.3 重试与退避

- 退避序列（按尝试次数 n=1..8）：`30s, 2m, 10m, 30m, 2h, 6h, 12h, 24h`；`available_at = now() + delay`。
- 可重试：网络错误/超时、`408`、`425`、`429`、`5xx`、渠道限流与渠道暂时不可用。
- 不重试（直接 `dead`）：`400`、`401`、`403`、`404`、`405`、`410`、`413`、`415`、`422` 与 `CHANNEL_CONFIG_INVALID`、`SSRF_BLOCKED`。
- 测试投递 `max_attempts=1`，一次失败即 `dead`。

### 5.4 保留期

`webhook_deliveries` 默认保留 30 天（`DOCFABRIC_WORKER_WEBHOOK_RETENTION_DAYS`），Worker 定时清理（启动即跑 + ticker，默认 24h）；清理只删除终态（`succeeded`/`dead`）且已超过保留期的记录。

---

## 6. 渠道适配器

### 6.1 通用 Webhook

- `POST` `target_url`，`Content-Type: application/json`，超时默认 10s（`DOCFABRIC_WEBHOOK_TIMEOUT`）。
- 请求头：`X-DocFabric-Signature: sha256=<hex>`、`X-DocFabric-Signature-Version: v1`、`X-DocFabric-Timestamp: <unix 秒>`、`X-DocFabric-Delivery: <deliveryId>`、`X-DocFabric-Event: <kind|core.change.v1>`、`User-Agent: docfabric-webhook/1`。
- 签名：`HMAC-SHA256(secret, "<timestamp>.<原始请求体>")` 的十六进制。
- 成功判定：`2xx`；重定向视为失败（SSRF 客户端拒绝重定向）。
- 禁用代理环境变量、不复用 Cookie、不做重试外的任何副作用。

### 6.2 IM 渠道

| 渠道 | 端点 | 载荷 | 加签 |
| --- | --- | --- | --- |
| 飞书 | 群机器人 `target_url` | `msg_type=text`（默认）或 `interactive` 卡片；`content.text` 为渲染文案 | 可选：`timestamp`（秒字符串）与 `sign = base64(HMAC-SHA256(key = timestamp + "\n" + secret, message = ""))`（官方自定义机器人算法：签名串作 HMAC key、消息为空） |
| 企微 | 群机器人 `target_url`（含 `key`） | `msgtype=text`（默认）或 `markdown` | 无（凭 URL key） |
| 钉钉 | 自定义机器人 `target_url` | `msgtype=markdown`，`markdown.title` + `markdown.text` | 加签：`timestamp` 毫秒 + `sign` = urlencode(base64(HMAC-SHA256(secret, timestamp + "\n" + secret))) |
| Slack | Incoming Webhook `target_url` | `{"text": ..., "mrkdwn": true}` | 无 |

- 统一渲染模板：`【DocFabric】<summary>` + 目标 `title` + 操作者 + 深链；正文按渠道上限截断（飞书/企微 4096、钉钉 20000、Slack 40000 字符），截断保留深链。
- 渠道响应非 `2xx` 或 JSON 结构不符合预期 → 映射为 §6.4 错误码；渠道返回业务错误码（如钉钉 `errcode != 0`、企微 `errcode != 0`、飞书 `code != 0`、Slack `ok != true`）同样视为失败并按可重试性分类。

### 6.3 SMTP 邮件

- 采用组织级配置；`security='tls'` 直连 TLS、`'starttls'` STARTTLS、`'none'` 明文（仅允许在显式开启 `DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP=1` 或环回测试场景使用）。
- 发件人 = 配置 `from_name` + `from_address`；收件人 = 订阅 `recipients`；主题 `【DocFabric】<summary>`；正文为纯文本渲染（含深链）。
- 使用 Go 标准库 `net/smtp` + `crypto/tls`，零新增依赖；失败按 §5.3 分类（`535` 认证失败 → `CHANNEL_AUTH_FAILED` 不重试）。

### 6.4 错误码（封闭集合）

`CHANNEL_CONFIG_INVALID`、`CHANNEL_AUTH_FAILED`、`CHANNEL_RATE_LIMITED`、`CHANNEL_UNAVAILABLE`、`CHANNEL_RESPONSE_INVALID`、`SSRF_BLOCKED`、`PAYLOAD_TOO_LARGE`、`INTERNAL_ERROR`。

---

## 7. 安全、权限与审计

1. **密文**：secret 与 SMTP 密码使用 AES-256-GCM 密文（`v1.<nonce>.<ct>`），AAD 固定为 `docfabric-notify-v1`（与 OIDC 的 `docfabric-oidc-v1` 隔离）；密钥来自现有 `DOCFABRIC_OIDC_SECRET_KEY` 主密钥（复用密钥、隔离用途）。
2. **一次性明文**：`create` / `rotate` 响应返回明文 secret，之后不可再取；管理端一次性展示（复用 API 令牌页范式），不落 Web Storage。
3. **SSRF**：写入与投递双重校验。写入时（订阅 `targetUrl` 与 SMTP `host`）只看字面内容、不做 DNS 解析（Core 请求路径内不发生网络调用）：绝对 `http(s)`、长度 8～2048、不含空白/控制字符、拒绝 userinfo 与 fragment、拒绝云元数据主机名、环回主机名与被策略禁止的字面 IP（私网、链路本地、未指定地址、运营商级 NAT），`ALLOW_LOOPBACK` 开关只放开环回一类；IM 机器人 URL 的查询串原样保留（凭据在其中）。投递前再对解析出的地址做同一套校验，并使用拒绝重定向的 SSRF-safe 客户端。
4. **目标 URL 展示**：对项目管理员/组织管理员展示完整 URL；其他角色不可见订阅。
5. **审计**：订阅创建/更新/删除/轮换/测试与 SMTP 配置变更写入事务级审计（项目级 `core_change_audit` 配对；组织级扩展 `organization_change_audit` operation 白名单）。
6. **零泄露**：通知载荷、投递记录 `payload`、错误摘要中不得出现正文标记、批注正文、Token、Cookie、secret 明文或密文。

---

## 8. 管理端 UI

1. **组织设置 →「通知与 Webhooks」**（新组织导航项，路径 `#/org/notifications`）：
   - SMTP 服务器配置卡（主机/端口/用户名/密码一次性写入/发件人/加密方式/启用开关；`hasPassword` 掩码）；
   - 订阅列表（名称、渠道、作用域=组织、事件过滤摘要、启用开关、最近投递状态）与创建/编辑对话框（渠道切换时字段联动、事件勾选、`rawEvents` 开关、secret 轮换入口）；
   - 投递记录表（时间、事件、渠道、状态、尝试次数、HTTP 状态、耗时、错误码；按状态/渠道/订阅筛选；测试记录标记）；
   - 一键测试按钮（返回 `202` 后轮询记录状态）。
2. **项目设置 →「通知」**（项目导航项，`#/projects/{id}/notifications`）：项目级订阅与投递记录，权限跟随项目管理员；组织级配置以只读提示引用。
3. **状态与交互**：加载/空/错误/`403`/归档只读；`412` 保留草稿并确认重载；一次性 secret 展示与"我已保存"清空；`1440×900` 与 `390×844` × 明暗双主题零横向溢出、axe `0` critical/serious、键盘可达与焦点恢复。
4. **不复用**：不新增运行时依赖，不引入表单库；校验为手写纯函数（复用 `FormField`/`Field` 组件与 problem 映射范式）。

---

## 9. 验收矩阵（`P3-T069` 必测）

| 场景 | 断言 |
| --- | --- |
| S1 迁移与升级 | 空库 `0001..0005` = 5 迁移 / 146 表 / 幂等重放；存量 `0004→0005` 全部 142 张既有表逐字节一致（`md5(row_to_json)` 多重集）、零合成 outbox/audit 行 |
| S2 组织级订阅 | 组织管理员 CRUD 成功；普通成员读写均 `403`；`If-Match` 缺失 `428`、不匹配 `412`；同 `Idempotency-Key` 重放不重复创建；跨组织隔离 `404` |
| S3 项目级订阅 | 项目管理员 CRUD 成功；`Viewer`/`Editor` `403`；归档项目写 `409`、读只读；订阅只影响本项目事件 |
| S4 secret 生命周期 | `create`/`rotate` 各返回一次明文；之后读取只有 `secretPrefix`/`hasSecret`；数据库列内无明文（SQL 断言）；密文 AAD 与 OIDC 隔离（错 AAD 解封失败） |
| S5 事件发射 | 提审/退回/批准各产生一条对应 kind；评论编辑重算不重复发射既有提及；站点激活发射 `site.activated`；构建失败发射 `site.build_failed`；过期扫描幂等（连续两次扫描不重复告警） |
| S6 通用 Webhook 投递 | 本地接收端校验签名（用 secret 独立复算）、`timestamp`/`delivery`/`event` 头、信封结构；载荷 grep 无正文/批注正文/Token 标记 |
| S7 重试与死信 | 端点先 `500` 后 `200` → 最终 `succeeded` 且 `attempts>1`；持续 `401` → 立即 `dead` 不重试；持续 `500` → `attempts` 达上限后 `dead`；`available_at` 按退避序列推进（缩短退避的测试配置下验证序列） |
| S8 IM 适配器 | 飞书/企微/钉钉/Slack 各一个本地 mock 端点，校验协议字段与加签（钉钉 `timestamp+sign`、飞书 `timestamp+sign`、企微 key、Slack mrkdwn）；渠道业务错误码 → `dead` 判定符合 §5.3 |
| S9 SMTP | 本地 SMTP 捕获服务收到邮件（收件人/主题/正文含深链）；认证失败映射 `CHANNEL_AUTH_FAILED` 不重试；未配置 SMTP 时订阅创建被 `422` 拒绝 |
| S10 一键测试 | `POST .../tests` 返回 `202`；投递记录 `isTest=true`、`max_attempts=1`、失败不重试；不进入正式告警 |
| S11 保留期清理 | 将终态记录 `created_at` 回拨超过保留期 → Worker 清理删除；`pending` 记录不被清理 |
| S12 管理端 UI | 组织页与项目页完整 CRUD、投递记录筛选、一次性 secret 展示与清空、`412` 保留草稿、归档只读；`1440×900`/`390×844` × pine/midnight 零横向溢出、axe `0` critical/serious、焦点恢复；成员访问 `403` 视图 |
| S13 根级门禁 | `toolchain:check`/`validate-contracts`/`codegen:check`/`db:smoke`/`db:constraints`/`core:integration`（290/290 零豁免）/`worker:smoke`/`lint`/`test`/`build` 全部退出码 `0`；两轮隔离验收 `0` fail / `0` unverified |

---

## 10. 非目标

- 不做站内通知中心（站内已有批注收件箱）；不改造其派生逻辑。
- 不做历史事件重放、DLQ 批量重放与告警升级策略（归 `v1.2` 运维控制面）。
- 不做渠道侧配置探测、机器人创建或第三方账号管理。
- 不投递正文/快照，不提供"把通知作为审批动作"的能力。
- 不新增运行时基础设施（MQ/缓存/协同服务）与前端运行时依赖。
- 不修改 KDoc / Publication / Search / MCP 契约，不重开历史门禁（`P0-EXIT`～`P8-EXIT`）。
