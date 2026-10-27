# ADR-025 — Public-access Audience risk confirmation

- Status: Accepted for P3-T011 implementation
- Date: 2026-10-27
- Basis: approved 2026-10-17 design decision B.4, ADR-003 (rule 7) / 019 / 020 / 021 / 022, and the P3-T011 refinement

Audience stays a content classification label (`Public / Customer / Partner /
Internal / Private`); it is never an ACL, never a site access mode and never
reader authentication. A public (anonymous) Site whose pinned revisions
include a non-Public classification may only produce publication input after
a Project administrator explicitly confirms that exposure. This ADR records
the exact confirmation semantics the frozen rules left open; nothing here
authorizes anonymous readers by itself — publication still requires the
existing generation gate, a build, and a future explicit activation.

The exposure report is derived, never authored: `getSiteAudienceRisk`
recomputes the ADR-021 funnel (the exact helper snapshot generation uses) and
lists every distinct non-Public `(documentId, audience)` pair the public Site
would publish right now, with the pinned revision's title for display. A
restricted draft access mode exposes nothing anonymously, so its report is
empty and confirmation is meaningless there. The read requires administrator
or the currently admitted Site owner — the same admission as sources reads —
so restricted-Space scope never reaches ordinary members, and it stays
readable after archive. It writes nothing and emits no events.

The confirmation is an attestation of a seen scope, not a configuration:
`confirmSiteAudienceRisk` takes exactly the `covered` pairs the administrator
saw, and under the Site write lock requires set equality with the freshly
recomputed exposure. Extra or missing pairs are 422 with request-position
pointers, so a dialog that went stale mid-review is rejected instead of
silently authorizing more content than was shown. Only a Project
administrator may confirm (ADR-003 rule 7: the Site owner cannot substitute
for this decision even though the owner may build and preview); 24-hour
principal/Site/key replay follows the established POST pattern, and a fresh
key re-confirms by replacing the single row.

Enforcement stays at the mutation that would publish: the snapshot gate in
ADR-022 passes only when every currently flagged pair is covered by the
stored confirmation (`flagged ⊆ covered`), and keeps its original
per-document 422 pointers otherwise — including when no confirmation exists,
which is exactly the pre-T011 behavior. Preview creation reuses the same
generator and inherits the same gate; the confirmation itself never
invalidates previews because it changes no content. Narrowing is safe: when
content shrinks or a classification falls back to Public, the superseded
pairs in the stored coverage are harmless, and re-confirmation is not forced.

Invalidation is derived, not written. Any change that introduces an
uncovered pair — new or newly approved non-Public documents, a revision whose
audience classification differs from the confirmed one, source, enabled-
locale, fallback or product-version-context edits that newly pin such
content — makes the confirmation insufficient at the next generation. The
rules are classification-scoped, not revision-scoped: replacing a pinned
revision's body under the same `(documentId, audience)` pair does not widen
the anonymous exposure and does not force re-confirmation. This reading is
recorded here as the honest interpretation of "旧确认不能默默授权更广内容".

Storage is one replaceable row per Site (migration 0023, 23 migrations /
62 tables) with the covered pairs closed at SQL level to the contract shape
and Audience enum, plus the established 24-hour replay table. One
metadata-only `site-audience-confirm` event (target kind
`site_audience_confirmation`) and its paired audit commit in the same
transaction; the event never carries the covered list, titles or content. A
withdrawal endpoint is intentionally not provided — no frozen rule requires
one, and re-confirmation plus derived staleness cover the operational need.

Validation covers admission (owner-may-read/403-on-confirm, member 403,
masked 404, revocation, archive), exact-set equality and pointer diagnostics,
gate relaxation with an unchanged unconfirmed negative, growth/escalation
staleness, replay and fresh-key semantics, lock serialization against
concurrent content growth, and late-failure rollback with zero residue. The
admin UI presents the approved access/authentication prototype's local
corrections: policy display with Phase 7 entries explicit, the Audience/
authentication separation note, the exact exposure list, and an explicit
administrator acknowledgment dialog. Self review is explicitly not
independent review.
