# ADR-032 — Project FAQ and exact editorial revisions

Status: Accepted for P5-T001 implementation, 2026-11-07. Extends ADR-004/006/010/015/016/019/030.

FAQ is a Project-owned identity, with independent Locale variants. It has no Space,
Collection membership, Primary category, category ACL or Document alias. Project
membership determines the existing four roles and read/edit/submit_review/approve
actions. Audience is classification only. Unauthorized identity reads are masked
by the existing Project admission chain.

The question is plain text and the answer is formal KDoc, retaining stable block
IDs and exact approved same-Project/same-Locale Snippet references. Mutable drafts
hold question, answer, Audience and applicable product version IDs. Only creation
of a new identity may omit versions to adopt the current Project default. Adding
a Locale supplies versions explicitly and does not replay a later Project default.

OpenAPI 0.31.0 adds ten operations over six paths: Project create/list; identity
read; Locale create; draft get/save; Revision create/list; editorial get/action.
FAQ creation and adding a Locale are idempotent. Saves replace complete draft
content, require a strong actor/role-bound ETag and explicit nullable approved
basis, and never create a Revision. A conflict returns only authorized current
FAQ draft and approved comparison context under FAQ_CONFLICT (409/412).

Revision creation freezes the exact saved token, allocates max+1 per identity and
Locale, and does not submit. Submit selects an existing exact revision. Approve
and return consume that pending target; return requires a reason. Save during
review does not change its target. Archive is terminal per Locale and preserves
approved history. Project archive freezes all writes. Every POST reauthorizes and
checks archive before replay; protocol effects, content, decisions and audit commit
together. No restore or implicit publication is introduced.

Forward migration 0029 adds independent FAQ identity/content/history/protocol
storage, database immutable history and monotonic allocation constraints, and
transactional core.change.v1 events with paired immutable audits. FAQ events are
explicitly irrelevant to both existing Document search projections in this task;
P5-T005 owns FAQ indexing. Existing Publication manifests, Site heads, prior
migrations, Document contracts and historical fixtures remain unchanged.

P5-T002 owns categories and related documents; P5-T003 owns UI; P5-T004 owns
publication consumption and reader pages. This ADR does not claim those deliveries.
