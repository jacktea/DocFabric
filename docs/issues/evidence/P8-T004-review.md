# P8-T004 — 自审记录

- Date: 2026-11-15
- Reviewer: ZCode (deepseek-v4.1-flash) — **自审**，无第二执行者；不声称独立审查
- Scope: P8-T004「访问/反馈事件与保留期」

## 复核范围

1. **规格与依赖**：P4-EXIT / P4-T006 / ADR-031 已读；P8-T003 Done @ `a3b6a0a`；P8-T004 由 outline 细化为 execution；registry 状态 In Progress、Owner、baseline 与依赖一致；未把 Planned/Deferred 当授权。
2. **契约**：`api/openapi.yaml` 0.56.0 / 170 操作；三个 additive 读者操作 `recordSitePageView` / `getSiteFeedback` / `submitSiteFeedback`；`ReaderAnalyticsPageView` / `ReaderAnalyticsFeedback` / `ReaderFeedbackTally` / `AnalyticsUnavailableProblem`；cases 524 / protocol 1202；生成物由 `pnpm codegen` 生成，未手写。
3. **迁移与数据**：0044 仅新增 2 张原始明细 + 4 张日聚合表；route/visitor key/计数/面隔离 CHECK；聚合表主键或部分唯一索引；db:smoke 44/120 与 db:constraints 正反例通过。
4. **analytics 模块**：
   - `VisitorDayKey` 将 site+UTC day+session 放入 SHA-256，截断 128 bit；不存原始会话/身份/IP/UA。
   - `FeedbackTally` 使用“历史日聚合 + 当日原始明细”；0/0 → `null`；不重复计算当日聚合。
   - `Retention` 同一事务先聚合后删除；`pg_try_advisory_xact_lock` 防并发；`day <= cutoffDay` 已有聚合时跳过，避免部分删除日缩水；`DryRunRetention` 只读。
   - Worker 启动即跑、周期执行、优雅退出等待；`analytics-retention` 命令可重跑；legacy purge 先聚合。
5. **Core/Reader**：
   - `analyticsGate` 复用 `LoadServingPublication` 与 `authorizePublicReader`；public 忽略凭据、restricted 401/403、未知/停用 404、畸形 400、写入失败 503。
   - `PublicReaderHandler` 对两个 analytics POST 解析读者凭据；CORS 允许匿名 POST 预检且带凭据不通配；private middleware 同源代理并转发凭据。
   - Reader PV 组件、投票组件、404 不计数、fixture 不伪造、错误不阻塞、键盘/390px。
6. **验证与证据**：根命令、db 两项、server/worker smoke、真实 Core 3030 响应/170 操作/1134 事件、保留期命令、真实 Reader UI、site-renderer 62 测试、截图与台账已登记；失败与未验证项如实记录。

## 自审发现并修正

| 问题                                                                                                                          | 修正                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 生成绑定的 `ReaderAnalyticsFeedback.helpful` 是 `bool`，运行时无法区分“缺字段”和 `false`；缺 `helpful` 的请求被当成反对票写入 | 契约改为必填 `vote: helpful                                                                                           | not_helpful` 枚举，缺失/未知值 400；fixtures/reader/tests 同步 |
| 集成测试首次 site build 的 `Idempotency-Key` 为 15 字符，低于 16 位下限，服务端 400                                           | 改为 `ae-build-create-*`（≥16）                                                                                       |
| 集成测试用带参数的 `pool.Exec` 执行两条 SQL，pgx 扩展协议拒绝多语句                                                           | 拆成两次 `exec`                                                                                                       |
| 集成测试“89 天”边界行写成 `now-89d-23h`（实际落在 cutoff 日），聚合日期断言无行                                               | 改为精确 `now-89d`；cutoff 日单独用 ±1h straddle 行验证                                                               |
| 不变性检查的 `outbox_events` 基线早于 restricted 站点创建，误报 Analytics 写事件                                              | 在最终 analytics 调用前重新取基线，并再写一次 PV/反馈后断言不变                                                       |
| 新操作未进入 core:integration 的 LIVE_CONTRACT 捕获，170 操作覆盖失败                                                         | 测试 helper 增加三个 analytics operation 的响应捕获；204 body=null                                                    |
| 404 页复用 ReaderLayout，会误记 PV                                                                                            | 增加 `disableAnalytics` prop，404 页关闭                                                                              |
| UI 错误态故意拦截 503 被 Chromium 记为 console error，导致最终断言失败                                                        | 只允许含 `503` 的两条预期资源错误，其他 console error 仍失败                                                          |
| 根 `pnpm lint` 仅既有 pnpm-lock Prettier 漂移；手工根 tsc 仍报既有 `kdoc-render-consistency.mjs` 类型错误                     | 不改无关文件；如实登记，site-renderer/admin tsc 与 go vet 通过                                                        |
| `analytics_daily_searches` 的 nullable scope 不能做 PK                                                                        | 用 admin/reader 两个 partial unique index + CHECK 面隔离，delete+insert 按日重算                                      |
| `helpfulRate` 需要显式 null                                                                                                   | OpenAPI `anyOf[number,null]` 生成 `nullable.Nullable[float32]`；handler 用 `NewNullNullable` / `NewNullableWithValue` |

## 遗留风险 / 未验证

- 无独立审查。
- 未验证非 Chromium、屏幕阅读器、真实触屏、生产反代/TLS。
- 未做生产规模/高并发压测；PV 每加载一行，V1 未测大数据量。
- 页面 PV 依赖 reader JS；禁用 JS/阻止 cookie/storage 时不上报或回退到会话级去重。
- remote 静态导出的跨域浏览器埋点未单独跑真实浏览器；Go 集成覆盖 CORS 预检/匿名 POST，helper 单测覆盖 URL/credentials，private SSR 浏览器覆盖事件全链路。
- route 只做形态校验，不按当前 manifest 拒收；TOP 内容标题映射归 P8-T005。
- 管理端 Analytics API/看板/趋势/TOP/未命中检索归 P8-T005；本项不含样例或静态图表。
- 无热门搜索/别名/自动转派/AI；无机器人过滤/限流/反作弊。
- 事件为观测信号，不是计费/授权/审计记录。
- 根 `pnpm lint` exit 1（pnpm-lock Prettier 漂移）与既有 `kdoc-render-consistency.mjs` tsc 错误未在本项修复。
