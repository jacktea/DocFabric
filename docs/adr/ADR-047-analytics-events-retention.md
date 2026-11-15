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
