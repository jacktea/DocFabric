2026-11-23：P2-T080 随 [ADR-057](../../docs/adr/ADR-057-retire-product-versions-and-publication-v3.md) 退役 `project_version` 目标种类与 `version-create`/`version-update` 操作（收敛为 **40 种 target kind / 69 个 write operation**）；既有 `outbox_events` 与 `core_change_audit` 中的历史 `project_version` 记录保持不可变只读。

2026-12-12：P3-T072 随 [ADR-072](../../docs/adr/ADR-072-mcp-authoring-and-asset-ingestion.md) 新增 5 个管理侧 MCP 容器/素材写操作（`mcp.create_project`、`mcp.create_space`、`mcp.create_space_folder`、`mcp.import_asset_from_url`、`mcp.upload_asset`），维持 **41 种 target kind / 103 个 write operation**。

2026-12-11：P3-E14 随 [ADR-071](../../docs/adr/ADR-071-outbound-webhooks-and-notifications.md) 新增 target kind `webhook_subscription` 与 5 个通知订阅操作（**41 种 target kind / 98 个 write operation**）、组织范围事件类型 `core.notification-settings.change.v1`，以及独立事件类型 `notification.event.v1`（见下文「P3-E14 Notification events」）。

2026-10-29：P3-T012 新增站点显式停用（OpenAPI 0.23.0 / 88 操作 / 57 路径；26 迁移 / 71 表；31 事件来源 / 40 写操作），见 [ADR-029](../../docs/adr/ADR-029-site-deactivation-archive-reader.md)。未推送、合并或部署，P3-EXIT 未放行。

2026-10-29：P3-T009 新增精确发布历史与复用制品回滚（OpenAPI 0.21.0 / 85 操作 / 54 路径；25 迁移 / 69 表；30 事件来源 / 39 写操作），**Done / self_review_passed（自审，非独立审查）**。见 [ADR-027](../../docs/adr/ADR-027-publication-history-rollback.md)。未推送、合并或部署，P3-EXIT 未放行。

# Core Events V1 — P1-T011

Private Core-to-Worker contract; not a reader feed, public API or authorization
grant. [ADR-019](../../docs/adr/ADR-019-core-change-events-audit.md) records ownership
and transactional decisions. Validate with `node scripts/core-events-contract.mjs`
or `pnpm validate-contracts`; live captures run in `pnpm core:integration`.

## Envelope and audit

[change.schema.json](change.schema.json) defines the exact `outbox_events.payload`
for type `core.change.v1`. The Outbox row's id/project_id/event_type/aggregate_id/
occurred_at equal payload id/projectId/eventType/target.id/occurredAt. Schema version
is integer 1; incompatible changes require a new event type/schema. Unknown types
are failures, never successful discard. `change` is created/updated/deleted for the
actual source row; `operation` names the server dispatch that caused it.

`actorId` is the credential's user, `mutationId` is a server-generated opaque token
per request transaction (not a client key, trace, delivery ID or ordering token).
Each changed row gets its own UUID event `id`, stable on retry/redelivery.
`occurredAt` is database clock time, serialized in UTC. Consumers cannot order
transactions by clock time/UUID. No command or global stream sequence is promised.

[audit.schema.json](audit.schema.json) defines a record in `core_change_audit`:
eventId, projectId, actorId, operation, mutationId, occurredAt. It has a 1:1 foreign
key to the event; target/change/version details come from that retained envelope.
It records successful committed changes only, not denied attempts or HTTP access.
No new public audit listing endpoint or audit retention policy is introduced.

## Source coverage

| Source table                 | target.kind           | target.id / extra identity             | versions                                           |
| ---------------------------- | --------------------- | -------------------------------------- | -------------------------------------------------- |
| projects                     | project               | Project                                | metadataVersion                                    |
| spaces                       | space                 | Space                                  | metadataVersion                                    |
| space_nodes                  | space_node            | SpaceNode (Folder or Document node)    | metadataVersion                                    |
| documents                    | document              | Document                               | metadataVersion                                    |
| document_variants            | document_variant      | Document / locale                      | editorialVersion, approvedRevision, reviewRevision |
| document_working_copies      | document_working_copy | Document / locale                      | workingCopyVersion                                 |
| document_revisions           | document_revision     | Document / locale                      | revision, sourceWorkingCopyVersion                 |
| document_editorial_decisions | editorial_decision    | Document / locale / relatedId=decision | sequence, revision                                 |
| assets                       | asset                 | Asset                                  | metadataVersion                                    |
| asset_versions               | asset_version         | Asset                                  | assetVersion                                       |
| snippets                     | snippet               | Snippet                                | metadataVersion                                    |
| snippet_working_copies       | snippet_working_copy  | Snippet / locale                       | workingCopyVersion, approvedRevision               |
| snippet_revisions            | snippet_revision      | Snippet / locale                       | revision                                           |
| project_memberships          | project_membership    | Project / subjectId=user               | none                                               |
| space_role_grants            | space_grant           | Space / subjectId=user                 | none                                               |
| document_role_grants         | document_grant        | Document / subjectId=user              | none                                               |
| publication_builds           | publication_build     | Build candidate                        | metadataVersion                                    |
| site_deactivations           | site_deactivation     | Site                                   | metadataVersion                                    |
| publications                 | publication_snapshot  | Site snapshot                          | metadataVersion                                    |
| webhook_subscriptions        | webhook_subscription  | Subscription / relatedId=test delivery | metadataVersion                                    |

`versions` contains only applicable fields. Nullable approved/review/revision
values stay explicit null; absent means inapplicable. Versions are storage values,
not actor-specific HTTP ETags. Revision/sourceWorkingCopyVersion use their actual
immutable source columns. A deleted relationship carries the old identity. There
are no deletion APIs for content; the producer does not authorize new deletions.
An approval emits a revision-row update for Snippets or a variant/decision change
for Documents; it does not edit immutable content or publish anything. Draft saves
remain independent of immutable Revisions.

## Delivery and reconstruction

Core changes, events and audit rows commit/rollback together, including late
protocol-insert failure. Durable POST replay and archive no-ops generate no new
changes. One command can change multiple rows and produce multiple events. Consumers
deduplicate by `(consumer, event id)`, not mutation ID, and tolerate duplicate and
out-of-order delivery. Rebuild mutable state from canonical PostgreSQL with current
scope permissions and archive rules; an old event cannot restore access revoked
since it occurred. Exact historical consumers resolve the full Project/identity/
Locale/revision or Asset/version tuple. Events are hints, not content snapshots
or a full event-sourced history. Full rebuild still scans canonical source data.

P3-T006 registers a selective `core.change.v1` Publication builder alongside
`outbox.probe`. Only `publication-build-create` / `publication_build` INSERTs are
consumed (one atomic Core event/audit per admitted candidate). Other Core kinds
continue to fail/retry/dead-letter honestly. Build stages are runtime bookkeeping,
not broad invalidation consumers. Durable `(publication-builder-v1,event ID)`
inbox, exact build token/actor/project matching, current admission at completion
and artifact/inbox atomicity are specified in ADR-023.
`processed_at` means completion by the registered handler, not global delivery to
all future consumers. Future multiple projections must design fan-out/checkpoints
before sharing this single completion marker. Retry/dead-letter state is retained
in place; no automatic replay/retention tooling is delivered here. Row locks prevent
simultaneous live claims; an external effect can be repeated after rollback/crash.

Protocol/list/credential/bootstrap tables are excluded. Trusted direct SQL without
request context is not a supported business command or universal audit source.
No new indexing, publishing, governance permissions or user-facing workflow exists.

P3-T007 adds operation `site-preview-create` / target kind `site_preview`. A controlled preview transaction emits the existing snapshot-create event and then a metadata-only preview event; neither includes body/title/URLs/credentials. The exact preview-build queue emits publication-build-create, using the existing Worker. No acknowledgment-only consumer is added; non-build events keep the established retry/dead-letter behavior. Preview GET/expiry calculations emit no change events.

P3-T011 adds operation `site-audience-confirm` / target kind `site_audience_confirmation`. An administrator risk confirmation emits one metadata-only event (site/confirmation identity, actor, metadata token — never the covered classification list, titles or content) with its paired audit in the same transaction; a re-confirmation is an UPDATE with a fresh token and a new event. The advisory risk read emits no events, and the confirmation never publishes, builds or activates anything; the Worker keeps consuming only publication-build-create.

P3-T008 / ADR-026 adds metadata-only `publication_build_intent` and `publication_activation` sources (29 total), with `publication-build-intent`, `publication-activate`, `publication-auto-activate` operations (38 total). Site pointer and activation record events share one transaction/mutation and paired immutable audit. Worker stages and skipped-outcome bookkeeping do not invent content events.

P3-T012 / ADR-029 adds the metadata-only `site_deactivation` source and the `site-deactivate` operation (31 sources / 40 write operations). One command commits the immutable record plus the `sites.serving_state` update in one transaction; both rows emit under the same operation and mutation with paired audit. The authorized no-op repeat and idempotent replay emit nothing.

## P2-T050 Space metadata updates

Space metadata uses the existing `space` target kind and `space-create`,
`space-update` and `space-archive` operations. The payload remains
identity/version-only. Slug, description, defaults, maintenance IDs and
candidate names are excluded from the event and paired audit. An unchanged PATCH
or creation replay emits nothing. Assignment rejections and failed audit
inserts roll back the Space change together with its Outbox event. Candidate
reads and migration backfill do not emit business events.

## P7-T010 Organization profile

The only Organization profile source is an actual name or description update
from `organizations`, dispatched as `organization-profile-update`. The
[Organization profile event](organization-profile-change.schema.json) carries
the Organization ID, actor, transaction mutation ID, event time and new
metadata version. Its persisted envelope uses the event type
`core.organization-profile.change.v1`. The
[paired audit](organization-profile-audit.schema.json) references that event.
Both rows are immutable and commit with the profile or roll back together.

These records use `organization_change_outbox` and
`organization_change_audit`. The existing Project-scoped queue and its
Publication handler use a separate Project identity contract. The Organization
stream has no delivery consumer. The envelope excludes the name, description,
permissions and credentials. Reads, normalized no-ops, membership changes,
bootstrap SQL and migration backfill emit no profile events.

## P3-E14 Notification configuration audit (ADR-071)

Notification subscription and SMTP settings changes are audited in the same
transaction as the change, through the request context like every
`z_core_change` source:

- **Project-scoped subscription** changes emit one standard `core.change.v1`
  envelope with target kind `webhook_subscription`: `target.id` is the
  subscription, operations are `notification-subscription-create`, `-update`,
  `-rotate`, `-delete` and `-test` (`change` created/updated/deleted), and
  `versions.metadataVersion` is the subscription's version after the change. A
  test delivery additionally carries `target.relatedId`, the delivery ID. The
  row is inserted **already processed**: it is a ledger entry for an audited
  configuration change, not work for a Worker consumer, and the webhook fan-out
  trigger skips it, so a raw subscription never observes the configuration
  changes themselves. It pairs 1:1 with `core_change_audit` like any other
  `core.change.v1` row.
- **Organization-scoped subscription and SMTP settings** changes emit a
  `core.notification-settings.change.v1` event into `organization_change_outbox`
  paired with `organization_change_audit`. The
  [Organization profile event](organization-profile-change.schema.json) schema
  carries this event type alongside `core.organization-profile.change.v1`; the
  notification operations are `notification-subscription-create`, `-update`,
  `-rotate`, `-delete`, `-test` and `notification-smtp-settings-update`, and the
  optional `subscriptionId` names the subscription when the change is about one.
- No audit envelope carries a target URL, a recipient, a secret or its
  ciphertext: only identities, the actor, the operation, the change kind and the
  metadata version.
- A write without request context (operator SQL, migration replay) and a change
  that cascades from another entity's operation write no audit row, matching the
  `z_core_change` convention. A notification operation that changes a row it
  may not change aborts the transaction instead of being attributed to it.

## P3-E14 Notification events (ADR-071)

`notification.event.v1` is a second event type in `outbox_events`, like
`transfer.job.v1` or `site.distribution.v1`; it is **not** a Core change.

- [notification-event.schema.json](notification-event.schema.json) defines its
  payload as a closed object: the business `kind` (closed set of eight), the
  owning Organization and a required Project, the event `target`, the `actor`,
  a `title`, a `summary`, the UTC `occurredAt` and a console-relative
  `deepLink`. `occurredAt` always carries exactly six fractional digits and is
  the text of the row's `occurred_at` column, whichever emitter wrote the row.
  It never carries a body, an annotation body, an asset URL or a credential;
  `actor.displayName` is the only personal field.
- Every `deepLink` is a hash route the console parses: a Document review page
  (`/projects/{id}/spaces/{space}/docs/{document}/review?locale=`), a FAQ editor
  (`/projects/{id}/faq?faqId=`), a Document deep link (`/projects/{id}/documents/{id}`)
  or a Site's publishing tab (`/projects/{id}/sites?siteId=`).
- Emission happens in the business transaction (database triggers for editorial
  decisions, annotation mentions and publication activations) or in a Worker
  transaction (build failure, expiry scan). The webhook fan-out trigger expands
  each row into `webhook_deliveries` in that same transaction, and each delivery
  row keeps an exact copy of the envelope as its `payload` snapshot.
- The Core change consumers ignore these rows and they pair with no
  `core_change_audit` row: their source row change is already audited by its
  own `z_core_change` trigger. The Worker registers an acknowledgment-only
  handler for the type, so the rows are confirmed, never retried or
  dead-lettered.
- The synthetic event of a test delivery (`kind: subscription.test`) exists
  only in that delivery's payload; it is never written to `outbox_events` and
  is not a filterable business kind.

Validate with `node scripts/core-events-contract.mjs` or
`pnpm validate-contracts`; `pnpm core:integration` checks every live row of
both event types against the formal schemas, and additionally requires that
each `notification.event.v1` row repeats its `project_id`, its Project's
Organization and its `occurred_at` column, that the Core-emitted kinds
(`revision.*`, `annotation.mentioned`, `site.activated`) all occur, and that no
delivery row is a processed or altered copy of its event. The three
Worker-emitted kinds (`site.build_failed`, `document.expiring`,
`document.expired`) are exercised by the Worker database suites behind
`pnpm worker:smoke`.
