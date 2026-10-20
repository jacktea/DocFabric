# ADR-018 — Snippet drafts, approved exact revisions and consumer references

- Status: Accepted
- Date: 2026-10-20
- Scope: P1-T008; implementation acceptance is recorded separately.

## Decision

A Snippet belongs to one Project permanently. ADR-010 Project admission applies:
all members read; edit permits create/save/archive, submit_review freezes a saved
draft into an immutable revision, approve permits an explicit exact approval.
Space/Document grants never elevate library actions. No Snippet ACL or extra role.

Each Locale has an independent WorkingCopy and last approved pointer. Creation
opens one Locale. Saving replaces only that draft and rotates its actor-bound
strong token, even on identical input. Creating a revision requires the exact
saved wire token and explicit nullable approved basis; it neither approves nor
publishes. Historical revisions from the original tables remain readable without a new
WorkingCopy row; a missing legacy draft is still 404, never synthesized.
Revision numbering is global per Snippet (0003), allocated under its
identity lock as max+1, with no implicit latest or Locale fallback.

Approval selects an existing exact Locale/revision, under the current Snippet
identity If-Match and explicit nullable approved basis. Only an unapproved
snapshot can receive its one-time (approved_at, approved_by) pair. Approval of an
already approved target with a new key is 409 EDITORIAL_CONFLICT; exact successful
replay still works. The selected Locale approved pointer moves to that target. The formal response
schema requires the approval actor/time pair to be both null or both present.
The minimal API has no pending-review/return workflow: a full editor workflow
remains later work. Approval is an explicit reviewer decision, never publication.

Snippet identity ETags bind the complete representation, stored generation,
principal and effective Project role. Draft/revision creation, approval and
archive rotate that generation. Draft If-Match uses its own complete actor-bound
representation; changing its approval basis rotates the draft nonce. Stale
conditions give 412 RESOURCE_CONFLICT; explicit stale approval/saved bases give
409 EDITORIAL_CONFLICT. Missing/malformed conditions are 428/400.

The approved design includes explicit Snippet archive; the frozen parent rule
freezes writes. Archive is one-way at identity level and freezes draft/revision/
approval writes in every Locale; Project archive freezes the same writes and
creation. Reads and existing exact approved references remain valid. Referencing
a readable approved snapshot is not a write to the archived Snippet, so archival
does not invalidate such references or rewrite consumers. Archive replay may
return its original success on an archived Snippet, but still rechecks Project
archive and current edit permission. No delete or restore is introduced.

snippetRef binds the same Project, same consumer Locale, exact positive approved
revision. No fallback. Document creation/save, Revision creation, submit and
approve all validate the actual body after the full Document permission chain.
Snippet draft/save/freeze/approval apply the same reference check to nested
references. An absent, foreign, wrong-Locale or unapproved reference yields the
same 422 at /body, without target details. Project admission governs the Snippet;
custom Document grants cannot bypass library admission. Immutable approved
snapshots make nested references finite historical dependencies; no content
expansion, floating latest or recursive publication resolver is added.

Consumer upgrade is an explicit replacement of snippetRef in the consumer's
existing conditional PUT draft. It changes only WorkingCopy. Already submitted
or approved Revisions retain their precise body and references. The consumer
must freeze and submit a new Revision through T006 to approve the upgrade.
New Snippet approvals never write consumer drafts, Revisions or Publications.

The formal occurrence schema requires a null consumer revision for working_copy
and a positive precise consumer revision for revision sources.
Reference lookup returns direct Document WorkingCopy and immutable Revision
occurrences (block ID plus JSON pointer), including all historical pinned numbers.
It filters the complete ADR-010 Document chain before exposing any locations,
has no titles or counts, and excludes other Projects. It does not claim FAQ,
Publication or transitive resolver coverage. Lists use ASCII identity order;
reference order is Document ID, Locale, source, revision (null first), pointer,
encoded as a sortable occurrence key by the protocol validator.
15-minute durable snapshots bind actor, scope, Locale/filter, limit and permission
generation, so revoke/regrant cannot reuse an old page.

All POSTs use 24-hour exact durable replay scoped to principal, operation, target
and Locale. Canonical body and relevant If-Match bind intent. Authentication,
current permission and archive precede replay; replay precedes stale-basis checks.
Failures consume neither key nor revision number. Business changes, token rotation
and protocol records share one PostgreSQL transaction; no process-local state.
Forward 0014 preserves thirteen old migrations and existing approval/immutability
guards, adding working copies, protocol storage and identity/rotation guards.
