# ADR-019 — Core change events and atomic audit

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T011; delivery evidence is separate from this decision.

## Decision

The internal [Core Events V1 contract](../../api/events/README.md) defines
`core.change.v1` and its paired audit record. This is a versioned internal JSON
Schema contract, separate from HTTP OpenAPI 0.11.0; no HTTP operations change.

The Core request transaction sets transaction-local actor, operation and mutation
ID only after resolving the bearer credential in PostgreSQL. Payload/header role,
actor and trace claims are never trusted. Forward migration 0015 attaches an
allowlisted row-change producer to the eighteen business tables listed in the
contract. PostgreSQL triggers are persistence plumbing owned by Core; they confer
no authorization. Existing Go authorization, archive locks, preconditions and
durable replay checks remain responsible for admission. Protocol replay and list
snapshot tables are excluded. A row equality no-op emits nothing. A new persisted
concurrency nonce is a change even when its display text stays equal.

Every actual business row change in this context inserts an Outbox envelope and
one immutable audit row in the same transaction. Multi-row operations may emit
several events sharing a mutation ID. Trigger-induced version changes are covered
as well. Any producer/audit/protocol/commit failure rolls back all database effects.
Archive no-ops and durable success replays emit no new changes. Transaction-local
context does not escape to the next pooled request. Event IDs are UUIDs; time is
database occurrence time, not commit order or a global ordering guarantee.

Events are private invalidation/rebuild hints with identity and exact source
versions. They contain no title, body, Audience, role/mode values, review reason,
asset bytes/object key or credentials. An event does not authorize content access
or assert publication. Mutable source versions can already have moved when a
consumer reads; re-read canonical state and discard stale work, or resolve exact
immutable Revision/AssetVersion tuples when required. Permission or parent archive
changes invalidate descendant projections by scope; they do not fabricate a change
to every child, update history, build a Site or stop an active Site.

No production business consumer exists in Phase 1. The running Worker retains
only its probe registry and must fail unregistered `core.change.v1` honestly,
retaining retries/dead letters. Registering an acknowledge-only business handler
would falsely claim processing. A future consumer needs its own durable per-consumer
event-ID deduplication (not mutation ID), stale/version and authorization handling.
External effects remain at-least-once: a crash after an effect but before claim
commit can repeat the effect. No inbox/indexer/builder/event platform or exactly-once
promise is introduced here.

## Trust and operational boundary

The application database role is a trusted service identity, not an end-user
security boundary. Direct bootstrap/operator/migration/test SQL without Core
context is outside the HTTP business producer and emits no Core events. There is
no claim of universal database auditing or tamper resistance against a database
owner/superuser. Future operator workflows must explicitly establish an authenticated
actor or deliver their own contract before claiming this coverage. Business
envelopes and audit rows reject ordinary UPDATE/DELETE; Worker delivery bookkeeping
remains mutable. Retention/replay administration and audit-read UI/API are later work.

S3 writes still use T007's compensation boundary; PostgreSQL cannot atomically
commit external bytes. A committed Asset event references only the immutable
version identity. This change neither broadens storage guarantees nor publishes it.

## Verification

Real PostgreSQL and HTTP must show commit/rollback symmetry, a fault after business
and event writes, actor provenance, rejected/replayed/no-op/concurrent inputs,
permissions/archive changes, exact revisions and no sensitive data. Live event and
audit captures validate against the formal schemas, in addition to unchanged HTTP
contracts. Worker retry/dead-letter tests include a real produced business event;
a test consumer demonstrates redelivery and event-ID deduplication without being
registered in the production binary.
