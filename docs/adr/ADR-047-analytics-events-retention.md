# ADR-047 — Reader access/feedback events, daily aggregates and 90-day retention

- Status: Accepted
- Date: 2026-11-15
- Task: P8-T004
- Contract: OpenAPI 0.56.0 additive (three reader analytics operations); forward migration 0044; no Core event change
- Related: [ADR-031](ADR-031-search-metrics.md), [ADR-030](ADR-030-search-projection-isolation.md), [ADR-028](ADR-028-public-reader-serving.md), [ADR-041](ADR-041-private-site-runtime-access.md)

## Context

Frozen rule 10 has four Analytics definitions: PV counts page loads, UV deduplicates by anonymous session/user-day, zero-result rate is zero-result searches / all searches, and document helpful rate is helpful votes / all votes. Raw detail is retained for 90 days; daily aggregates are retained long term. P4-T006 and ADR-031 turned the search half into an executable contract: `search_query_metrics` stores one row per successful non-empty reader/admin search, refusals and empty-`q` browsing write nothing, `zero_result` is generated from the final response total, the ratio is not computed for a zero denominator, and `search-metrics-purge` deletes raw rows older than 90 days. ADR-031 explicitly left the aggregate tables, the scheduled retention path, PV/UV, helpful votes and the display to Phase 8.

P8-T004 owns the events and retention, not the management dashboard. P8-T005 owns the Analytics read API and page. Without a single storage/aggregation contract the same traffic could be counted by the dashboard, the reader widget and a sample chart in three different ways; without a privacy rule the UV dedup key could become a tracking identifier. The reader is a static export on its own origin (or a private SSR runtime), so the event path must work both cross-origin with CORS and same-origin through the private reader middleware.

## Decision

### 1. Metric semantics

1. **PV.** One successfully rendered reader page load is one page view. The reader reports it after the page script runs; a normal reload or a back/forward reload counts again, a bfcache restore does not. Unknown/deactivated Sites, restricted Sites without a valid reader credential, 404/error pages and failed static builds count nothing. The event timestamp is the Core receive time in UTC; no client-supplied timestamp is accepted.
2. **UV.** UV is distinct **Site + UTC day + anonymous session**. The reader keeps a first-party random 128-bit session value in a `SameSite=Lax` cookie (`docfabric_reader_visitor`, 30 days, JS-readable so the reader can attach it to the event). Core never stores the raw value: it stores `visitor_day_key = hex(sha256("docfabric.reader.visitor.v1" | siteId | UTC date | session))[:32]`. The site and date are inside the hash, so the stored key cannot be correlated across Sites or days and cannot be reversed to the session. The event body carries the session only over the request; it is never logged or persisted.
3. **Helpful votes.** A vote is unique per **Site + route + UTC day + anonymous session**. Re-submitting the same value is idempotent; submitting the opposite value replaces the current vote without increasing the total; a new UTC day is a new vote. Total votes is the number of deduplicated voter-day rows, not the number of clicks. Helpful rate is helpful votes / total votes; a zero denominator returns `null` and is never displayed as 0%.
4. **Zero-result rate.** Unchanged from ADR-031: one successful non-empty-query 200 is one search; zero result is the response's final `total = 0`; refusals, empty `q` browsing and 503s are neither detail nor denominator; the ratio is not computed for a zero denominator.
5. **Attribution.** PV and votes aggregate at `day + siteId (+ route)`. The raw rows also carry the serving `publicationId` observed at event time for traceability, but the daily aggregate deliberately drops it: a document's page views and helpful rate follow the reader-visible route across Publications, while the exact serving Publication is still recorded per event. Search aggregates keep the ADR-031 grain: `day + surface + projectId` for admin and `day + siteId + publicationId` for reader. No cross-surface merge exists.

### 2. Storage

Forward migration `0044_analytics_events.sql` adds six tables:

- Raw detail (90 days): `analytics_page_views` (one row per accepted page load), `analytics_feedback_votes` (one current row per Site+route+visitor-day, upserted, with `created_at`/`updated_at`).
- Long-term daily aggregates: `analytics_daily_page_views`, `analytics_daily_visitors`, `analytics_daily_feedback`, `analytics_daily_searches`.
- Database `CHECK`s enforce the Publication route shape, a 32-character lowercase hex visitor key, non-negative counts, `helpful_votes <= total_votes`, and the same admin/reader surface isolation as `search_query_metrics`. Daily tables use primary keys or partial unique indexes so a recomputation cannot create duplicate buckets.
- No existing table, Core event, audit, search projection, Publication or editorial structure changes. Analytics events are not Core Events.

### 3. Aggregation and retention

1. Aggregation buckets by the event's **UTC calendar day**. The retention run aggregates every UTC day present in raw detail and then deletes raw detail older than `now - 90 days` (the exact boundary from ADR-031) in the same transaction.
2. A day strictly after the cutoff day is always recomputed with delete+insert, including the current day. A day at or before the cutoff day is recomputed only when no aggregate row exists yet: after the first retention run the cutoff day's raw rows may be partially deleted, and recomputing it would silently undercount. The first run still aggregates the still-complete raw day before deleting. This makes the job idempotent and keeps every historical aggregate complete.
3. `analytics-retention` runs this transaction with a PostgreSQL transaction advisory lock; concurrent workers skip instead of duplicating work. The Worker runs it once at startup and then every `DOCFABRIC_ANALYTICS_RETENTION_INTERVAL` (default one hour). `--dry-run` reports without writing or deleting. The legacy `search-metrics-purge` command aggregates search metrics before its delete so a manual run cannot destroy a search aggregate.
4. Raw detail is best-effort telemetry, not an audit or billing record. Refused/garbage events do not reach the tables; accepted events are not deduplicated at write time (PV) or are deduplicated by the frozen vote key (feedback).

### 4. Reader event contract

Additive OpenAPI 0.56.0 operations, all under the existing public-reader security modes (`{}`, `bearerAuth`, `cookieAuth`):

- `recordSitePageView` (`POST /public/sites/{siteId}/analytics/page-views`) accepts `route` (Publication ASCII route shape, 1..512) and `anonymousSessionId` (16..128 URL-safe characters), returns `204`. It resolves the current serving head through `LoadServingPublication`; the client cannot choose the `publicationId`.
- `getSiteFeedback` (`GET /public/sites/{siteId}/analytics/feedback?route=...`) returns `{ route, helpfulVotes, totalVotes, helpfulRate }`.
- `submitSiteFeedback` (`POST /public/sites/{siteId}/analytics/feedback`) accepts `{ route, helpful, anonymousSessionId }`, upserts, and returns the same tally.
- Public-mode Sites ignore credentials and answer anonymously. Restricted-mode Sites apply the same live P7 reader gate as the publication reads: missing/invalid credential 401, no effective Project access 403, with no title/count/content disclosure. Unknown Site, deactivated Site and absent head share the reader's 404. Malformed input is 400. A database/write failure is an honest `503 ANALYTICS_UNAVAILABLE`, never a fake 204.
- `Cache-Control: no-store` on all responses. Anonymous CORS allows GET and the two POSTs with `Content-Type`; credentialed requests never get a wildcard origin. In private SSR mode the reader middleware proxies the same GET/POST to Core with the reader's own credential, same-origin and uncached.
- The reader treats every analytics failure as non-blocking: reading is never blocked, no count is fabricated, and a failed vote can be retried.

### 5. Display contract (handed to P8-T005)

The reader tally and the future Analytics page must use the same sources: **completed UTC days from the daily aggregate tables, the current UTC day from raw detail**. They must not recompute a second definition, seed sample numbers, or render static charts as business data. A zero denominator is `null`/“不计算”, not 0%. The page must preserve the admin/reader surface separation and never merge the two search surfaces without an explicit cross-surface definition. The Analytics read API, filters, charts, TOP content and failed-query presentation are P8-T005, not this task.

## Alternatives considered

- **Store UV as a raw session/IP/UA identifier.** Rejected: it would create a tracking identifier and violate the frozen privacy boundary. A Site+day-scoped hash is enough for the required dedup.
- **Use a Core-issued cookie / credentials for dedup.** Rejected: public readers are anonymous; a Core cookie would be cross-origin, would connect Analytics to console identity and would not work for static exports.
- **Count vote clicks as total votes.** Rejected: repeated clicks or vote changes would inflate the helpful rate. The frozen “user-day” dedup makes the denominator a voter count.
- **Aggregate only at midnight.** Rejected: a delayed or restarted worker would leave gaps, and the reader widget needs today's live tally. Hourly idempotent recomputation plus a startup run self-heals.
- **Delete raw detail before aggregating.** Rejected: a failure between the two would lose the long-term metric. The official path aggregates and deletes in one transaction.
- **Always recompute the cutoff day.** Rejected: after a partial purge the remaining raw rows are not the full day, so the aggregate would shrink. Existing aggregates are kept for days at/before the cutoff.
- **Use the client's build-time publication id.** Rejected: a stale static export could attribute today's page view to an old Publication; the serving head is resolved server-side, like `searchSite`.
- **Expose search terms or per-route vote counts to anonymous readers beyond the current route.** Rejected: only the current route's tally is returned, and the failed-query/top-content views stay behind the authenticated Analytics API in P8-T005.

## Consequences

- Rule 10's PV/UV/helpful half now has executable tables, endpoints, privacy rules, aggregation and a scheduled 90-day retention path; P4-T006's search half is aggregated by the same job without changing its meaning.
- The Reader gains a real, anonymous feedback widget and page-view instrumentation; failed telemetry is invisible to the reader and cannot break a page.
- Two additive migrations worth of new storage (six tables, 114→120) and three additive operations (167→170); no Core event, search projection, editorial, Revision, Site Draft or Active Publication change.
- The Analytics dashboard remains P8-T005; it must consume these aggregates and the completed-day/current-day rule rather than inventing a parallel count.
- The 90-day raw window means per-route voter identity and page-view detail disappear after retention; only the day/site/route aggregates remain. No anti-abuse, rate limiting or bot filtering exists in V1 and must not be claimed.

## P8-T005 — 管理端读取补充（2026-11-15）

OpenAPI 0.57.0 新增只读 `getProjectAnalytics`。认证沿用 console session 和 Bearer。直接授予的 Project 管理员拥有全部项目 Space 和 Document 的读取权，是此报告的分析权限。当前 Document 读取按直接 Project 成员角色解析。仅凭 Team 获得的有效管理员角色可能仍无法读取自定义权限 Document；站点负责人和公开读者身份同样不会授予分析权限。长期站点日 UV 以及站点检索总数没有内容权限维度，因此授权在任何站点枚举和计数前完成。请求只能选当前项目的一个 Site。项目或站点越界与未知资源共用 404，匿名返回 401。响应 `no-store`。

- **时间范围。** 日期选择与趋势统一使用 UTC 日历日，替代原型的 Asia/Shanghai 标签。首尾均包含，默认最近 30 个 UTC 日期（含当天），单次最长 366 天。当前日上界为请求读时间；已完结日从四张长期日表读取，依赖既有 Worker 刷新，UTC 换日后可能暂未落入该日最近的增量。读事务使用一致快照，不回扫已完结日原始事件补齐，也不重分桶。
- **计数与单位。** 趋势逐日返回 PV、当日去重 UV、读者检索次数和两个比率的分子/分母。跨日 UV 合计明确称为访客日，同一会话跨日可贡献多个访客日。两个期间比率各用期间分子之和除以相应分母之和；零分母为 `null`。站点检索汇总覆盖该站点在窗口内的 reader Publication，排除 admin 检索。
- **热门访问内容。** 先从当前 serving Publication V1 manifest 映射 document、FAQ 和 API 的 route 与标题，再对可映射的 route 按窗口 PV 降序取前 5 项。站点汇总仍计入其余站点页面访问，未知 route 不作为榜单项目返回。旧 Publication 访问沿用相同 route 归属，因此排名使用当前发布标题。无当前 serving Publication 时榜单为空，历史站点汇总仍可读取。
- **未命中检索。** 认证管理端在所选日期和精确滚动 90 天保留窗口的交集内，按 `search_query_metrics.query_text` 已保存的原始副本精确分组。只列出现过零结果的前 10 个词，每词分母为同一明细窗口的全部同词 reader 检索。响应返回明细保留下界 `queryDetailsSince`。长期总数仍依赖日聚合，明细可用范围及前 10 项会影响词条列表覆盖。文本不写日志，不发布匿名热门词或搜索别名。
- **控制台。** 保留原型筛选、五张指标卡、趋势与双榜单布局。去掉样例数字、未定义的上期对比以及变更内容的操作，详情表可键盘展开。无需更新迁移、事件、Retention 或 Reader 行为。

## V1 发布就绪口径对齐：Reader 分析寻址与 P6-T006 制品无内部标识（2026-12-13）

为对齐 [P6-T006](../issues/phase-6/P6-T006.md)「Developer Portal 公开制品无内部标识」与本 ADR §4 `/public/sites/{siteId}/analytics/*` 寻址口径，正式确认如下交付边界：

1. **默认 Multi-Site Runtime（[ADR-053](ADR-053-unified-site-runtime-and-entrypoints.md) §5.1，`source.managed === true`）**：`ReaderLayout.astro` 与 `search.astro` 仅输出同源相对网关端点（`analyticsEndpoint` / `searchEndpoint`，即 `{mountPrefix}/_gateway/*`），由服务端基于内部解析上下文转发 Core；公开与受限 HTML 及客户端脚本 **100% 零 `siteId`、零 `coreBaseUrl`**。
2. **独立纯静态 `export` 模式（`DOCFABRIC_RENDERER_MODE=export` 或单站 `DOCFABRIC_SITE_ID` + `DOCFABRIC_CORE_URL`，无 Node 同源网关）**：因现行 OpenAPI 的 `recordSitePageView`、`getSiteFeedback`、`submitSiteFeedback` 均以 `/public/sites/{siteId}/analytics/*` 寻址（`sites.slug` 仅组织内唯一，静态 CDN 站点无反代解析服务端上下文），`<script type="application/json" data-reader-analytics-config>` 内嵌 `{ siteId, coreBaseUrl }` 与 `P6-T006` 已明确豁免的 `/search` `data-search-config`（`siteId`）属**同一静态跨域寻址正式设计例外**。
3. **不变红线**：Portal 页面的可见内容、Hero、面包屑、导航与 API 契约正文仍严格禁止展示或泄露 `definitionId`、`emptyDefinitionId`、`publicationId`、`siteId`、`projectId` 或 `definitionRevision`。验收脚本 [`scripts/developer-portal-core.mjs`](../../scripts/developer-portal-core.mjs) 与本节保持一致（2026-12-13 经用户授权同步，[r4 证据](../issues/evidence/P8-EXIT-release-readiness-r4.md)；同步前该脚本对整页做无例外的 `siteId` 字面断言，与第 2 条冲突）：静态 `export` 模式逐页断言恰好一个 `data-reader-analytics-config` 岛屿、内容恰为 `{ siteId, coreBaseUrl }`，窄化剥离该岛屿后其余文本继续执行原严格零泄露断言并追加 Core 地址；默认 Multi-Site 模式另断言 6 个路由的 HTML 与客户端脚本零 `siteId`、零 `coreBaseUrl`。
