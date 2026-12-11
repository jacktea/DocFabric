# P3-T069 下一会话交接 — `P3-E14` 两轮真实隔离全栈验收与批次收口

- 生成时间：2026-12-12
- 当前分支 / 基线：`codex/v1.1-batch-d`，HEAD `caa65585`（工作区含 T068 未提交变更）
- 当前契约事实：OpenAPI **0.98.0 / 290 操作**；迁移 **0005 / 146 表**；`P3-T064`～`P3-T068` 已 **Done / `self_review_passed`（自审）**
- 任务状态：`P3-T069` 保持 **Planned**，等待用户明确授权后认领；不要自动开始

## 1. 进度摘要

1. `P3-T064` 交付迁移 0005、OpenAPI 0.98.0、Core 18 个通知操作与密文模型。
2. `P3-T065` 交付业务事件发射点、通知事件 Schema/夹具与过期扫描。
3. `P3-T066` 交付独立投递循环（claim/退避/死信/保留期）、签名信封、`DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS` 与取消不计次。
4. `P3-T067` 交付 5 类渠道适配器与统一错误码分类（Slack 纯文本 `ok`、企微 2048 字节、SMTP 双重 SSRF）。
5. `P3-T068` 交付管理端组织「通知与 Webhooks」与项目「通知」页面、`webhookService.ts` Http/Fixture 双实现、一次性 secret、412 草稿保留、归档只读、成员 403、投递筛选/游标分页与一键测试轮询；证据见 [P3-T068](../evidence/P3-T068.md)。
6. 剩余只有 `P3-T069`：在一次性真实隔离环境连续两轮覆盖 S1～S13，并跑根级 10 条门禁完成 E14 收口。

## 2. 代码与契约锚点

- 任务规格：[`docs/issues/phase-3/P3-T069.md`](../phase-3/P3-T069.md)；Spec §9（S1～S13）与 §4.2/§8。
- OpenAPI：`api/openapi.yaml`（0.98.0）通知操作；`packages/core-client/src/schema.gen.ts`。
- 管理端：
  - `apps/admin-web/src/services/webhookService.ts`（Http/Fixture、18 操作、problem/pointer 映射、纯函数）；
  - `apps/admin-web/src/components/notifications/OrganizationNotificationsView.tsx`（组织/项目共用视图、SMTP、订阅、投递、测试轮询）；
  - 接线 `App.tsx`、`components/shell/WorkspaceSlot.tsx`、`components/shell/ProjectAppShell.tsx`、`fixtures/mockData.ts`、`packages/ui/src/components/icon.tsx`；
  - 测试 `apps/admin-web/src/tests/p3-t068-webhook-ui.test.ts`（15 项）。
- 后端行为：`backend/internal/core/webhook_*.go`（18 操作、校验、一次性 secret、审计）；`backend/internal/worker/webhook_channels.go`（渠道字段语义与错误码）、投递循环/保留期。
- 验收范式：`docs/issues/evidence/P3-T062-acceptance.mjs`、`scripts/acceptance-harness.mjs`（`createResourceTracker`/`freePort`/`startPostgres`/`startRustfsWithBucket`/`startMeilisearch`/`waitFor`/`loginCoreSession`）。
- 交付物：`docs/issues/evidence/P3-T069-acceptance.mjs`、`P3-T069-report.json`（`schemaVersion/updatedAt/passed/runs[]`）、`P3-T069.md`、`P3-E14-closeout-next-session.md`。

## 3. S1～S13 验收要点（Spec §9）

| 场景 | 必测断言 |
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

### S12 重点复核清单（基于 T068 已实现语义）

- 组织 `#/org/notifications`：SMTP 保存后只显示 `hasPassword`；订阅创建/编辑/启停/轮换/测试/删除；投递筛选（状态/渠道/订阅）与游标分页；测试记录带「测试」徽标。
- 项目 `#/projects/{id}/notifications`：同订阅/投递；SMTP 只显示只读提示，浏览器网络面板不得出现组织 SMTP 请求。
- 成员（组织非管理员 / 项目 Viewer/Editor）访问：`AsyncState` 403 视图，无订阅 URL、secret、目标地址或计数泄露；不得先请求再渲染。
- 启停：网络面板应先 `GET` 单订阅取 `ETag`，再 `PATCH {enabled}` 带精确 `If-Match`。
- 创建：同一未修改草稿重试复用同一 `Idempotency-Key`；编辑字段后重建键。
- 412：服务端返回 `412` 后表单草稿保持不变，只有显式「查看最新版本」→「确认重新载入」才替换。
- 一次性 secret：创建/轮换后 Alert 出现一次；「我已保存」清空；`localStorage`/`sessionStorage`/`indexedDB` 无秘密；刷新后不可再见。
- `428`/`409 ARCHIVED`/`422`：错误文案与字段聚焦；归档项目隐藏写/测试/轮换/删除。
- 1440/390 × pine/midnight：DataTable 横向滚动容器不造成页面横向溢出；键盘 Tab 可到筛选、Switch、行操作；Dialog/Confirm 关闭后焦点回触发器或标题。

## 4. 环境与已知限制（务必先处理）

- **Go 工具链**：仓库要求 Go `1.25.5`；本机默认 `go` 为 `1.26.10`，`pnpm lint/test/build` 会在 toolchain 版本门禁直接退出 `1`。已安装 `/Users/xiaogang/go/bin/go1.25.5`；验收前请将其放入 `PATH` 前置（T068 使用 `ln -sf /Users/xiaogang/go/bin/go1.25.5 /tmp/docfabric-go1255/go` 后 `PATH=/tmp/docfabric-go1255:$PATH`）。不要修改 `.go-version` 绕过门禁。
- **Typst 真实编译**：沙箱默认无法解析 `packages.typst.org` 下载 `mitex-0.2.7`。T068 使用本机已有包缓存后根级 `pnpm test` 通过：`DOCFABRIC_TYPST_PACKAGE_CACHE=/Users/xiaogang/Library/Caches/typst/packages`。T069 若换机需联网或预热同一缓存，不得跳过该测试或伪造通过。
- **浏览器**：T068 未跑真实浏览器；S12 需生产 `admin-web` + Chromium + `@axe-core/playwright`，覆盖 1440×900/390×844 × 明暗主题、axe `0` critical/serious、键盘与焦点恢复。
- **真实 Core/Worker**：T069 必须使用一次性 PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Core/Worker；Fixture 不能作为业务集成证据。
- 现有工作区有 T068 未提交变更；T069 开始前确认保留这些修改，不 reset/覆盖。

## 5. 非目标边界

- 不新增产品功能；验收暴露的缺陷修复归属对应任务并记录。
- 不做远端 CI 运行（仓库不 push）；不替代浏览器权限或发布原子性证明。
- 不修改 `0001`～`0005` 迁移、OpenAPI、KDoc/Publication/Search/MCP 契约。
- 不自动 push/merge `main`；最终仅在 `codex/v1.1-batch-d` 本地提交。

## 6. 可直接复制使用的下一会话启动提示词

```text
请严格遵守 AGENTS.md 与 docs/README.md 的分层阅读协议，按 L0→L2 顺序加载：
1. docs/issues/registry.json（确认 P3-T064～P3-T068 为 Done，P3-T069 为 Planned）
2. docs/issues/phase-3/P3-T069.md 与 docs/issues/handoffs/P3-T069-next-session.md
3. docs/design/outbound-webhooks-spec.md §4.2、§8、§9，以及 docs/issues/evidence/P3-T068.md、P3-T067.md
4. docs/issues/evidence/P3-T062-acceptance.mjs、scripts/acceptance-harness.mjs、docs/issues/evidence/P3-T068.md 列出的管理端文件

请先认领 P3-T069（两轮真实隔离全栈验收与批次收口）并在 registry 登记 Owner/开始状态/基线，然后：
1. 新建 docs/issues/evidence/P3-T069-acceptance.mjs，用一次性 PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Core/Worker + 生产 admin-web + Chromium/@axe-core/playwright，连续两轮覆盖 Spec §9 S1～S13；至少启动本地 HTTP 接收端、飞书/企微/钉钉/Slack mock 与 SMTP 捕获服务。
2. 产出 P3-T069-report.json（two runs, 0 fail / 0 unverified, passed=true）与 P3-T069.md；记录真实命令、cwd、退出码、局限。
3. 跑根级 10 条门禁：toolchain:check、validate-contracts、codegen:check、db:smoke、db:constraints、core:integration（290/290 零豁免）、worker:smoke、lint、test、build。注意本机默认 Go 1.26.10 与仓库要求 1.25.5 不一致，请将 /Users/xiaogang/go/bin/go1.25.5 放入 PATH 前置；根级 test 需设置 DOCFABRIC_TYPST_PACKAGE_CACHE=/Users/xiaogang/Library/Caches/typst/packages，不得跳过。
4. S12 逐项实测：组织/项目页 CRUD、投递筛选分页、一次性 secret、412 保留草稿、归档只读、成员 403 不请求；1440×900/390×844 × pine/midnight 零横向溢出、axe 0 critical/serious、键盘与焦点恢复。
5. 完成后更新 P3-T069.md、registry、phase-3 README、STATUS.md 快照、ROADMAP，生成 P3-E14-closeout-next-session.md。仅本地编辑/提交，不 push、不合并 main，不自动开始 v1.2 任务。
```

## 7. 验收脚本实施调研（2026-12-12，只读调研，可直接采用）

### 脚本结构

- `docs/issues/evidence/P3-T069-acceptance.mjs`：入口；`--run round-1|round-2|gates`、`P3T069_FRESH`、`P3T069_KEEP_STACK`；场景编排、报告读写、`finally` 清理（同 `P3-T062-acceptance.mjs:82-91,1289-1317`）。
- `docs/issues/evidence/lib/p3t069-stack.mjs`：构建与启动。顺序 kdoc 包 → `pnpm console:embed --skip-go`（`scripts/console-embed.mjs:26-62`）→ `go build ./cmd/{server,worker,identity-bootstrap}` → site-renderer；bootstrap 身份、SQL seed、启动 Core/Worker（`P3-T062-acceptance.mjs:561-732`）。
- `docs/issues/evidence/lib/p3t069-mocks.mjs`：单 Node HTTP 接收端（按 path 配置 200/500/401/业务码/延迟）、4 类 IM mock、Node `net` SMTP 捕获（成功与 535 两模式）、HMAC 与飞书/钉钉签名独立复算。
- `docs/issues/evidence/lib/p3t069-browser.mjs`：Chromium、UI 登录、hash 路由、axe/溢出/焦点/pageDiagnostics（复用 `acceptance-harness.mjs:549,613,700`）。
- 产物：`P3-T069-report.json`、`evidence/logs/P3-T069/`、`evidence/screenshots/P3-T069/`、`P3-T069-gates.json`（10 门禁台账）。

### 场景落点（详见 Spec §9 与调研结论）

- S1：空库 + 存量双库；`git diff --quiet 775f3acb -- backend/migrations/0001..0004`；146 表、4 新表空、`z_core_change` 计数、142 表 `md5(row_to_json)` 多重集一致、outbox/audit 零合成行。
- S2/S3：org/project 双层 CRUD、403/404/409/412/428、幂等重放、跨组织/跨项目隔离。
- S4：一次明文、库内无明文、Node AES-256-GCM 用 AAD `docfabric-notify-v1` 复解、错 AAD 必败。
- S5：submit/return/approve、提及重算、激活、build failed、expiry 连扫幂等；kind/deepLink/summary 序列断言。
- S6：独立复算 `HMAC(secret, ts+"."+rawBody)` 与头、信封=DB 快照、载荷 grep 无正文/批注/Token/Cookie/secret。
- S7：`MAX_ATTEMPTS=3`；flaky→succeeded/attempts=2；401→dead/attempts=1；持续 500→dead/attempts=3；`available_at-last_attempt_at` 差额断言（退避无环境开关，SQL rewind 触发下一轮）。
- S8：飞书 `timestamp+sign`（key=`ts+"\n"+secret`、空消息）、企微 URL key、钉钉毫秒签名、Slack mrkdwn；业务错码 → dead 且码 ∈ §6.4。
- S9：未配置 SMTP 建订阅 422 `/smtp`；明文环回捕获；535 → `CHANNEL_AUTH_FAILED` 不重试。
- S10：`POST .../tests` 202 + `is_test=true/max_attempts=1/event_id NULL`；无 `notification.event.v1` outbox 行。
- S11：保留期回拨删除终态、pending 保留。
- S12：两页 CRUD/筛选/轮询/secret/412/归档/403；1440/390 × pine/midnight；axe 0；焦点恢复；pageerror/5xx 0。
- S13：10 门禁顺序跑，单独台账，不塞入 `runs[]`。

### report schema

```json
{"schemaVersion":1,"task":"P3-T069","epic":"P3-E14","baseline":"codex/v1.1-batch-d@caa65585",
 "updatedAt":"...","passed":true,"totalChecks":210,
 "runs":[{"label":"round-1","result":"passed","seconds":120,"environment":{},
   "checks":[{"id":"S6.3","label":"...","status":"pass","detail":null}],
   "scenes":[],"pageErrors":[],
   "summary":{"pass":105,"fail":0,"unverified":0}}]}
```

`passed = runs.length===2 && 每轮 result==="passed" && fail===0 && unverified===0 && pageErrors===0`；矩阵未执行项一律记 fail，不得记 unverified。

### 实施风险

1. **两轮必须串行**：`console:embed` 写共享 `backend/internal/console/dist`，且报告文件同一份；禁止并行。
2. **登录**：bootstrap 后 `must_change_password=true` 需 SQL 置 false；`DOCFABRIC_SESSION_COOKIE_SECURE=false`；`loginCoreSession` 返回 `docfabric_session=` 可直接作 Cookie。
3. **hash 路由**：登录后 `goto(coreOrigin+"/admin/#/org/notifications")`；刷新只请求 `/admin/`；ID 需 `encodeURIComponent`。
4. **SSRF/明文开关**：Core 与 Worker 都需 `DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK=true`；SMTP 明文需 `..._ALLOW_PLAINTEXT_SMTP=1`；SMTP mock 需 EHLO/AUTH 状态机，535 模式才触发 AUTH_FAILED。
5. **退避偏差**：`WebhookBackoff` 冻结 30s…24h，Spec §9 S7「缩短退避」不可实现；用 `MAX_ATTEMPTS` + SQL rewind + `available_at-last_attempt_at` 差额断言，并在证据注明。
6. **清理**：S7 悬挂端点与 SMTP 长连接会阻止 Worker 优雅退出；断言后先 `closeAllConnections`/销毁 socket，再 `dispose`；失败时先转存日志/截图/失败场景 JSON。
7. **Chromium/axe**：根 devDeps 已有 `playwright@1.65.1`、`@axe-core/playwright@4.14.0`；若 Chromium 未安装需先安装；axe × 双视口 × 双主题成本高，只对主页面与打开对话框各跑一次。
8. **迁移演练**：0005 为纯新增（表/索引/触发器），`verifyForwardMigrationUpgrade` 可复用；seed 触发 audit 后取基线，另补 `organization_change_*` 计数与 8 个新触发器断言。
