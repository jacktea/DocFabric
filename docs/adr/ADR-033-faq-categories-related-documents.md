# ADR-033 — Project FAQ categories and typed related Documents

Status: Accepted for P5-T002 implementation, 2026-11-07. Extends ADR-004/010/015/016/032.

FAQ categories are Project-owned, flat organization metadata. One FAQ identity may
belong to 0..N categories; zero active memberships is the explicit uncategorized
state. There is no Primary category, no category ACL, no Collection membership,
no Site navigation folder and no second FAQ identity or Locale variant. A category
never controls Audience, product versions, permissions or publication.

Category identity is an opaque `fct_*` id with an immutable Project. The name is
trimmed to 1..200 characters and unique within the Project case-insensitively
across both active and archived categories, so an archived name cannot silently
change meaning. `sortOrder` is a non-negative persisted presentation hint, not the
cursor order: category lists paginate by `categoryId` ascending, matching the
platform-wide identity order, and clients sort by `sortOrder` for display.
Archive is terminal and detaches every membership of that category in the same
transaction; V1 has no restore and no permanent delete of categories.

Membership is per FAQ identity, not per Locale. A full-set replacement requires
the effective Project `edit` action, an unarchived Project, an active category and
a FAQ with at least one non-archived Locale. It carries the membership view's
strong actor/role-bound ETag plus an Idempotency-Key whose successful response
replays exactly for 24 hours after current authorization and archive checks.
Duplicate, unknown, cross-Project and archived category ids share one masked 422
pointer; no category identity or count leaks. `listFaqs` gains additive
`categoryId` and `uncategorized=true` filters. They are mutually exclusive, and a
continuation cursor fixes the original filter in its snapshot.

Related Documents remain typed `documentRef` nodes inside the answer KDoc, the
same relation already defined by KDoc V1. FAQ never copies Document content and
never changes the referenced Document's Space. Save, Revision creation and
submit/approve revalidate each reference against the current principal and the
same Project; missing, cross-Project and invisible targets share one 422
`/answer` without a title or count. The read-only resolver
`getFaqRelatedDocuments` reports `available`, `archived`, `unavailable` or
`missing`: the latter two carry no title, summary or spaceId, and an archived
Space remains readable and reports `archived`. Document editorial state never
gates the FAQ. Resolving a title/summary for presence-only admin display uses the
FAQ Locale when the target Document has it and otherwise the first target Locale
in byte order; that is not a publication locale-fallback rule. P5-T004 owns FAQ
publication snapshots and P5-T005 owns indexing.

OpenAPI 0.32.0 adds eight operations over five paths: category list/create,
category read/rename-or-reorder, category archive, membership read/full replace
and related-document resolution. Forward migration 0030 adds
`faq_categories`, `faq_category_assignments`, category/membership guards,
transactional `core.change.v1` events with paired audits, an additive
`faq_list_snapshots.filter_key`, and an independent `faqs.organization_version`
concurrency basis. Every refusal declares `Cache-Control`; unknown identities are
masked 404, Project archive freezes all category writes, and reads remain
available.

The two new event kinds, `faq_category` and `faq_category_assignment`, and the
four `faq-category-*` mutation operations are explicitly `irrelevant` to both
existing Document search projections. FAQ indexing remains P5-T005. Historical
migrations, Publication manifests, Site heads, Document contracts and fixtures
remain unchanged.

P5-T003 owns category UI, P5-T004 owns FAQ publication sources and reader pages,
P5-T005 owns FAQ search and end-to-end acceptance. This ADR does not claim those
deliveries, FAQ restore, category hierarchy, per-category publication selection
or any category-based authorization.
