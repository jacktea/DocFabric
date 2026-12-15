# ADR-023 — Outbox Publication build candidates

- Status: Accepted for P3-T006 implementation
- Date: 2026-10-27
- Basis: approved design rules 3/5/6/7, ADR-003/017/019/022 and Publication V1

A build consumes an existing immutable `publications` row. It never rereads Site
draft, resolves latest revisions, rewrites a snapshot or activates a Site. The
`resolving` stage loads the already resolved snapshot. OpenAPI 0.17.0 adds four
operations: create/list under `/sites/{siteId}/publications/{publicationId}/builds`,
detail at `/sites/{siteId}/builds/{buildId}` and authenticated ZIP content at its
`/content` child. POST requires `{retryOf:null|buildId}` and a 24-hour
Idempotency-Key. Retry accepts only a failed candidate of the same Site/snapshot
and creates a new linked candidate; old failure evidence stays immutable. A fresh
key deliberately creates another build. Lists use principal/publication/limit/
permission-generation-bound snapshot cursors, ordered by build ID in C collation.
A cursor freezes progress too; clients refresh the collection to observe changes.

Migration 0021 adds build state/history, write-once artifact metadata, durable
request replay, list snapshots and the per-consumer event-ID inbox (21 migrations,
58 tables). Only build INSERT produces a `core.change.v1` event, source
`publication_build`, operation `publication-build-create`, with its atomic audit.
Stages are runtime bookkeeping outside Manifest and Core business change capture.
The original event contains only build identity, actor and immutable metadata token.
Worker handles only this source and rejects unrelated Core events honestly. This
is a single consumer; global fan-out/checkpoints remain future work. The inbox
records event IDs without a foreign key to the claimed Outbox row: the outer
claim transaction holds that row's FOR UPDATE lock on another connection. A
cross-connection FK check would deadlock; retained immutable envelopes and exact
handler identity checks supply the association.

The Worker takes a session advisory lock per build, commits visible stages
`queued → resolving → validating → building → succeeded|failed`, and releases
its lock on process loss. A redelivered in-flight build restarts from resolving.
It checks envelope/build/project/actor/token identity, reads the frozen snapshot,
validates its format/version/scope and safe unique resource paths, then loads
only exact Project/Asset/version metadata and bytes. Size, media type and SHA-256
must match the frozen resource. No arbitrary URL fetching, latest-resource lookup,
Reader/Core coupling or acknowledgment-only consumer is introduced. Individual
assets retain the 8 MiB limit; the candidate's uncompressed input budget is
128 MiB. Unsupported later-phase FAQ/API sources fail rather than silently drop.
Full Manifest V1 schema and reference-integrity validation remains the generation
contract; live HTTP manifests also run through the existing formal Ajv validator.

The deterministic ZIP contains `manifest.json`, `effective-theme.json` (the frozen
eight tokens already outside Manifest V1), and the resource paths frozen by T005.
Entries are sorted, stored without varying timestamps and hashed. The S3 key is
build-scoped and digest-addressed. Read-after-write verifies the artifact before
an atomic database commit records immutable artifact metadata, terminal success
and the consumer inbox. That commit rechecks current Core authorization and
Project/Site/pinned-Space archive locks; revoked work or newly archived pinned
sources fail. Admission uses the same checks; existing excluded archived sources
remain warning metadata. Completed business failures have a safe closed error code
and are acknowledged; explicit user retry creates another candidate. Database or
claim failures retain normal Outbox retry/backoff/dead-letter behavior. On the
last handler failure, the claim transaction atomically records BUILD_INTERRUPTED,
terminal build history and its inbox alongside the dead letter; explicit retry
therefore remains available instead of leaving an active build forever. An
already committed successful/failed outcome is preserved after ambiguous delivery. A crash
after artifact upload can leave an unreferenced object; no success is exposed.
Such orphans require later retention tooling. Objects are not deleted after an
ambiguous commit: a lost response must never cause deletion of a committed success.
No exactly-once external-effect claim is made.

Download rechecks current administrator/current-owner admission and verifies
artifact size/digest. Reads survive archive; unavailable/not-successful content is
409 BUILD_NOT_READY and missing/corrupt storage is 503 STORAGE_UNAVAILABLE. No
object keys or credentials enter API responses/errors/events. Success means a
packaged snapshot candidate, not rendered reader pages, preview eligibility,
activation or rollback. Hidden content, fallback, excluded archived sources and
navigation drops remain warnings. T007–T010 supply preview/activation/history/
reader rendering; there is no premature automatic-activation option.

The management panel preserves the approved publication/history hierarchy:
current release context, immutable summary, build identity, observable stages,
warning/failure and success-pending-activation. Exact-snapshot build, explicit
retry and candidate download use real Core. Current stage lists substitute for
the prototype's full release history; activation/preview guards remain later
issues. These scoped differences are recorded in execution evidence.

## 2026-12-15 修订

- **移除 128 MiB 硬编码限制**：Worker 与 Core 不再对候选归档施加上文中所述的固定 128 MiB 预算上限；改为由可选环境变量 `DOCFABRIC_PUBLICATION_MAX_BYTES`（默认 `0` 表示不限制）统一控制，单 Asset 仍保持既有的 `8 MiB` 限制。
- **全链路流式构建、分片上传与按 Range 校验**：Worker 构建期使用 `streamingZipWriter` 与暂存文件直接流式生成单一 `artifact.zip`（超过 `DefaultMultipartThreshold = 64 MiB` 时经 `PutStream` / `PutMultipart` 分片上传）；Core 激活/校验改由 `verifyAndIndexPublicationArchive` 通过 HTTP Range 解析 ZIP Central Directory 并结合单遍顺序 `GetStream` 校验 CRC-32、长度与 SHA-256（大条目溢写临时文件，超过 `inlineResourceVerifyLimit = 32 MiB` 不常驻堆内存）；候选制品下载支持 `?download=1` 或 `Accept: application/zip` / `application/octet-stream` 流式直出，并保留默认 JSON base64 契约向后兼容。
