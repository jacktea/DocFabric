# P3-T068 下一会话交接 — 管理端订阅管理、投递记录与一键测试 UI

- 生成时间：2026-12-12
- 当前分支 / 基线：`codex/v1.1-batch-d`，HEAD `08eeb7e2`（T064～T067 修复未提交，本地工作区）
- 当前契约事实：OpenAPI **0.98.0 / 290 操作**；迁移 **0005 / 146 表**；`P3-T064`～`P3-T067` 已 **Done / `self_review_passed`（自审）**
- 任务状态：`P3-T068` 保持 **Planned**，等待用户明确授权后认领；`P3-T069`（全栈验收）仍为 Planned

## 1. 进度摘要

1. `P3-T064` 已交付迁移 0005、OpenAPI 0.98.0、Core 18 个通知操作与密文模型。
2. `P3-T065` 已交付业务事件发射点、通知事件 Schema/夹具与过期扫描。
3. `P3-T066` 已交付独立投递循环（claim/退避/死信/保留期）、签名信封、`DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS` 与取消不计次；复核修复见 [证据](../evidence/P3-T066.md)。
4. `P3-T067` 已交付 5 类渠道适配器与统一错误码分类；Slack 纯文本 `ok`、企微 2048 字节、SMTP 双重 SSRF 修复见 [证据](../evidence/P3-T067.md)。
5. 后端投递链路已可由管理端操作触达：订阅 CRUD、SMTP 配置、投递记录查询、一键测试入队均有正式 OpenAPI 操作；只剩 `P3-T068` UI 与 `P3-T069` 全栈验收。

## 2. 代码与契约锚点

- 任务规格：[`docs/issues/phase-3/P3-T068.md`](../phase-3/P3-T068.md)；Spec §8（管理端 UI）与 §4.2（契约约定）。
- OpenAPI：`api/openapi.yaml`（0.98.0）通知操作；生成的 `packages/core-client` 类型。
- 管理端：
  - 组织导航与路由：`apps/admin-web/src/App.tsx`、`apps/admin-web/src/components/layout/WorkspaceSlot.tsx`、`utils/projectRoutes.ts`；
  - 一次性 secret 范式：`apps/admin-web/src/views/ApiTokensView.tsx`；
  - 卡片/编辑器/权限门控范式：`OrganizationSiteRuntimesView.tsx`；
  - HTTP：`apps/admin-web/src/services/http.ts`（同源 Cookie、problem 映射、`Idempotency-Key`/`If-Match`）；
  - 现有 fixture：`apps/admin-web/src/fixtures/mockData.ts`。
- 后端行为：`backend/internal/core/webhook_*.go`（18 操作、校验、一次性 secret、审计）；`backend/internal/worker/webhook_channels.go`（渠道字段语义与错误码）。
- 现有测试：`apps/admin-web/src/tests/`（服务契约/结构不变量/权限门控范式）。

## 3. 必测不变量（摘自 Issue AC）

1. 组织管理员可完成订阅创建/编辑/启停/删除/轮换 secret/一键测试；项目管理员在项目页完成同样操作。
2. 成员访问为 `403` 视图或只读不可见，不泄露 target URL/secret。
3. 一次性 secret 仅展示一次、可复制、可清空，且不写入 Web Storage。
4. `If-Match` 缺失/不匹配的 `428`/`412` 保留草稿、提示并支持确认重载。
5. 投递记录支持状态/渠道/订阅筛选与分页，测试记录有 `isTest` 标识。
6. SMTP 保存后 `hasPassword` 掩码正确，密码字段不回显。
7. `1440×900` / `390×844` × 明暗双主题零横向溢出、axe `0` critical/serious、键盘可达与焦点恢复。
8. `pnpm lint`、`pnpm test`、`pnpm build` 退出码 `0`。

## 4. 非目标边界

- 不修改 OpenAPI、迁移、KDoc/Publication/Search/MCP 契约；不改 `0001`～`0005` 迁移。
- 不实现投递重试/重放（只展示状态与测试入队）；不做真实渠道探测。
- 不做 `P3-T069` 全栈验收；不自动合并、push 或部署。
- 不重构既有页面与导航的其他条目；不新增前端运行时依赖或表单库。

## 5. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P3-T064～P3-T067 为 Done，P3-T068 为 Planned）
2. docs/issues/phase-3/P3-T068.md 与 docs/issues/handoffs/P3-T068-next-session.md
3. docs/design/outbound-webhooks-spec.md §4.2、§8，以及 docs/issues/evidence/P3-T066.md、P3-T067.md
4. apps/admin-web/src/App.tsx、components/layout/WorkspaceSlot.tsx、utils/projectRoutes.ts、views/ApiTokensView.tsx、views/OrganizationSiteRuntimesView.tsx、services/http.ts、fixtures/mockData.ts

请先认领 P3-T068（管理端订阅管理、投递记录与一键测试 UI）并在 registry 登记 Owner/开始状态/基线，然后实现：
1. 新增 webhookService.ts（Http 用 createCoreClient + apiFetch，Fixture 双实现；Idempotency-Key/If-Match、problem 映射、一次性 secret）。
2. 组织设置「通知与 Webhooks」视图：SMTP 配置卡（hasPassword 掩码、密码不回显）、订阅 CRUD/启停/secret 轮换、投递记录筛选分页、一键测试（isTest 标识）。
3. 项目设置「通知」视图：项目级订阅与投递记录，权限门控（组织管理员/项目管理员可管理，成员只读或不可见）。
4. 一次性 secret 展示一次并可清空、不落 Web Storage；412/428 保留草稿并确认重载；归档只读。
5. 补 apps/admin-web/src/tests/p3-t068-*.test.ts：服务契约、结构不变量、权限门控、412/428、一次性 secret。
6. 运行 pnpm lint、pnpm test、pnpm build，记录真实退出码到 docs/issues/evidence/P3-T068.md；自审后更新 P3-T068.md 与 registry（Done/self_review_passed/evidence/handoff），生成 P3-T069 交接。仅本地编辑，不 git add/commit/push/merge，不改后端契约，不跑 P3-T069 全栈验收。
```

## 6. 实现调研结论（2026-12-12，只读调研，可直接采用）

### 文件清单

- 新增 `apps/admin-web/src/services/webhookService.ts`：Http/Fixture 双实现、草稿校验、problem 映射、投递过滤/游标。
- 新增 `apps/admin-web/src/components/notifications/OrganizationNotificationsView.tsx`：同文件导出 `OrganizationNotificationsView` 与 `ProjectNotificationsView`，共用内部 `NotificationsView`（按 scope 切换），减少一条 inventory。
- 新增 `apps/admin-web/src/tests/p3-t068-webhook-ui.test.ts`。
- 修改：`fixtures/mockData.ts:167,254`（org/project 两条 nav）；`App.tsx:657` 组织分支；`components/shell/WorkspaceSlot.tsx:440` 前 lazy 分支；`components/shell/ProjectAppShell.tsx:733` 标题「通知」；`tests/state-matrix-invariants.test.ts:37` 12→13（Spec §8 授权的第 13 项）；`tests/p2-t066-cleanup-boundaries.test.ts:30` 219→220；`docs/design/admin-ui-migration-inventory.json` 新 TSX 条目（Done+evidence+sha256）；建议 `packages/ui/src/components/icon.tsx:216` 将 notifications 映射 `BellIcon`。

### 页面结构

- 组织 `#/org/notifications`：`ListPage` 标题「通知与 Webhooks」；区块① SMTP 卡（host/port/username/password 一次性写入/fromAddress/fromName/security/enabled；`hasPassword` 只显示已设置/未设置；PUT 不发 `If-Match`）；②订阅表（名称、渠道、作用域=组织、事件过滤摘要、启用 Switch、最近投递、操作：编辑/测试/轮换/删除）；③投递表（时间、事件、渠道、状态、尝试次数、HTTP 状态、耗时、错误码；状态/渠道/订阅筛选+游标；`isTest` 显示「测试」徽标；投递 schema 无 `channel`，需按 `subscriptionId` 联订阅补齐）。
- 项目 `#/projects/{id}/notifications`：同订阅/投递；SMTP 只读提示「使用组织级配置」，不调用 GET SMTP（项目管理员会 403）。
- 编辑器 Dialog：名称、渠道（编辑时只读）、目标 URL、收件人（smtp，1–20）、签名密钥（仅创建：webhook 必填、IM 可选、slack/smtp 禁止）、8 类事件 Checkbox+`rawEvents`、enabled；渠道能力用纯函数联动。
- 412：只 `setConflict(true)`，不 `setDraft`；提供「查看最新版本」与确认后「重新载入最新版本」（复用 `OrganizationSiteRuntimesView.tsx:362-416`）。
- 一次性 secret 复用 `ApiTokensView.tsx:581-615`：warning Alert + 复制 +「我已保存」，仅组件 state 清空。
- 权限：组织页非 `administrator` 用 `AsyncState unauthorizedKind="forbidden"` 且不请求；项目页 `demo || currentProject.role==="administrator" || session.role==="administrator"`；归档只读 banner 且隐藏写/测试/轮换/删除。

### 服务层语义

- 类型取 `components["schemas"]["WebhookSubscription"]` 等；Http 用 `createCoreClient({baseUrl,fetch:apiFetch})`，org/project 路径写死字面量 if/else，避免动态拼接丢类型。
- create 发 `Idempotency-Key`（未传则 `randomId()`）；PATCH 发精确 `If-Match`；create/PATCH/rotate/SMTP 读取响应 `ETag` 并以 `/^"[^"]*"$/` 强校验；DELETE 204 只查 `response.ok`。
- 错误统一 `WebhookError(status, problem)`；覆盖 400/403/404/409（ARCHIVED、IDEMPOTENCY_KEY_REUSED、IDEMPOTENCY_IN_PROGRESS）/412/422（pointer `/targetUrl` `/recipients` `/channel` `/smtp` `/secret` `/host` `/password` `/username`）/428。
- 纯函数：`channelCapabilities`、`subscriptionDraftFrom/Errors/CreateBody/UpdateBody`、`smtpDraftFrom/Errors/UpdateBody`、`describeEventFilters`、`mergeLatestDelivery`；`UpdateBody` 永不包含 channel/secret。
- SMTP 密码语义：省略=保留、`null`=清除、`username=null` 必须同时 `password=null`；422 `/password` 聚焦密码框。

### Fixture 策略

- mockData 只加两条 nav，订阅/投递/SMTP 行放 `webhookService.ts`（仿 `siteRuntimeService.ts:573` 的 `FIXTURE_*`），避免污染既有 fixture 不变量。
- `FixtureWebhookService({scope, readOnly?, archived?, subscriptions?, deliveries?, smtp?, idempotencyStore?, testDelayMs?})`：org 实例只列 `projectId=null`，project 实例按 projectId 过滤；深拷贝；`secret` 仅 create/rotate 返回值携带，`view()` 只出 `secretPrefix`/`hasSecret`；项目切换由 `WorkspaceSlot` `key={currentProject.id}` 隔离。

### 关键坑

1. inventory 未登记新 TSX（`status:Done`+evidence+sha256）会直接 lint 失败；`p2-t066` 硬编码 219 必须同步改 220。
2. `state-matrix-invariants.test.ts:37` 硬编码 12 必须改 13，并在 Execution Record 说明依据 Spec §8。
3. UI hygiene：禁 `transition-all`/legacy class/Section 内直接 Card；原生 `input/button/select/table` 零出现，用 `@docfabric/ui` 组件。
4. 启停也需先 GET 取 ETag 再 PATCH，禁止列表行内直接 PATCH。
5. 一次性 secret 只进 React state；创建 Idempotency-Key 在草稿未改时重试复用、编辑后重建，避免 `IDEMPOTENCY_KEY_REUSED`。
6. 测试/轮询用 `seqRef`+定时器清理，筛选变化即取消，最多 15 次×1s。
7. 412 严格保留草稿，任何「自动刷新表单」都违反 AC；静态测试切片守护。
8. 不新增表单库/zod；`pnpm exec prettier --check` 必须过。
9. 真实 1440/390、明暗双主题、axe、键盘与焦点恢复归 P3-T069，静态测试不得声称已通过。
