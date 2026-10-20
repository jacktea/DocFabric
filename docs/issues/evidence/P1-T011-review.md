# P1-T011 separate self-review — 2026-10-20

- Reviewer: Codex (GPT-6), same model/executor; **self-review, not independent review**.
- Implementation candidate: `fb3d52eedb83ad766d7bab085b6de0421e9fcd8b`.
- Actual source baseline: `ecacad5f47c1a0229827740e09e35238375ea4d7`.
- Scope: all 34 candidate files, committed migration/producer/context, closed
  event/audit schemas, real integrations, altered historical no-publication checks,
  toolchain ownership, command evidence and limits. No external execution model.

## Findings and disposition

No blocking runtime correctness defect found in the candidate. Actor settings
follow successful database credential resolution and precede dispatch; all three
settings are transaction-local. Error/status rejection precedes commit, and
deferred commit failure leaves cleanup active. Protocol replay never changes a
business row. The migration's producer uses explicit source/identity mappings and
only allowlisted version fields, with one event and audit insertion per changed
row. Source mapping and exact immutable tuples are checked by live schemas/SQL,
not by response fixture success alone.

Worker algorithms and production handler registry are byte-preserved (only two
package comments changed). Business envelopes/audits reject ordinary rewriting;
non-business probe deletion and delivery fields remain usable, confirmed by real
worker smoke. Future consumers must validate the formal payload and handle
event-ID deduplication, staleness, current permissions, scope invalidation and
multi-consumer fan-out. A single existing processed marker is not a broadcast bus.
Direct SQL without request context is explicitly excluded; no database-owner
tamper-resistance or external atomicity is claimed.

The three predecessor test edits exclude **only** `core.change.v1` from old
no-publication-work checks; all original request/response assertions and old
fixture/migration/codegen bytes remain protected. The new suite proves actual
multi-row content rollback, actor spoof rejection, grant deletion and archive
events, no-op/replay rejection, late failures and real independent-sink redelivery.
Root test and core integration serve different claims; plain test skips are not
called database acceptance.

Documentation finding: current workspace/startup descriptions in root README and
backend README still said business operations were 501/producers were future work.
Corrected those operational descriptions to current 49 operations and Core
producer/probe-only consumer boundary. No runtime behavior or frozen rule changed.
Historical Issue/Gate/evidence files were not rewritten to hide their old scope.

## Evidence and next admission

The fixed audit passed at Review and again at Done: 860 historical files, 93 other Issues, 9 Gates,
fourteen migrations and unchanged HTTP/codegen/dependencies. Required successful
commands and repaired development failures are in [command evidence](P1-T011-commands.json).
The source candidate has 1140 live HTTP responses and 391 formal event/audit pairs,
all 18 source kinds and 24 write operations. Database/worker checks also passed
after adding explicit producer/immutability-trigger discovery to fresh/upgrade
acceptance. The documentation correction is checked by final diff/audit; source
checks are not spuriously repeated for a prose-only correction.

P1-T012 dependencies were checked individually: P0-EXIT and T002 through T010 are
Done with evidence (some self-reviewed), and T011 is now eligible for Done after
this review. T012 stays Planned/unowned; its handoff is preparation only. P1-EXIT
is unchanged and requires its own joint evidence decision.
