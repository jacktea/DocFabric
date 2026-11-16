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
| project_versions             | project_version       | ProjectVersion                         | metadataVersion                                    |
| spaces                       | space                 | Space                                  | metadataVersion                                    |
| collections                  | collection            | Collection                             | metadataVersion                                    |
| documents                    | document              | Document                               | metadataVersion                                    |
| collection_documents         | collection_membership | Document / relatedId=Collection        | none                                               |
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
