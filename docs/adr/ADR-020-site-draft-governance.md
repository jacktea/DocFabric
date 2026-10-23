# ADR-020 — Site identity, draft settings and overview pins

- Status: Accepted for P3-T001 implementation
- Date: 2026-10-23
- Basis: approved 2026-10-17 design decisions, P3-T001 refinement, ADR-003/010/013/019

Site belongs to one Project and is independent of Space. Multiple Content Sources and their resolution remain P3-T002. Creating a Site accepts a template only as a one-time initializer for theme preset and access draft mode; no permanent template/type discriminator is stored. Navigation and source editing remain later tasks. Every template produces the same editable draft schema.

Site identity carries an owner, lifecycle and read-only current Publication pointer. A separate draft stores name, description, base path, canonical URL, locale policy, product-version context, access draft mode and theme preset. Project default Locale/product version are copied once at creation. Changing those defaults does not update existing drafts. A save only replaces draft settings and rotates its strong representation ETag; it cannot create, mutate, activate or deactivate a Publication. The schema's Publication access policy remains a separate immutable future snapshot; selecting a draft access mode is not reader authentication or Audience risk approval.

Project members may read Sites. Project administrators create Sites, assign a current same-Project member as owner and replace overview pins. An administrator or the current owner may save a draft. Owner is a governance field, not a fifth default role or a Space ACL. Removing a member removes admission through existing Project authorization; owner identity may remain historical until reassigned. Archived Projects freeze writes. Site archive/disable and full runtime authorization remain P3-T012/Phase 7.

`listSites`, `createSite`, `getSite`, `saveSiteDraft`, `updateSite`, `getSitePins`, `replaceSitePins` extend OpenAPI 0.12.0 with complete fixtures and generated clients. Reads use no-store. The Site ETag includes representation authorization and metadata version; owner and draft changes share this basis. Creation uses 24-hour principal/Project/key-scoped durable idempotency with authorization rechecked on replay. Lists use permission-generation-bound, fixed-expiry snapshots ordered by id with COLLATE "C". Hidden identities return the existing masked 404.

Overview pins are an ordered Project configuration, replaced atomically under their own strong ETag. An administrator may choose zero to three unique same-Project Site identities. Project and organization locks serialize limit/authorization checks with writes; rejected requests do not leave partial rows, audit or outbox records. With no explicit pins, the UI labels its deterministic first-three-by-id selection as default. Overview always has at most three slots and a link to the complete list. Site summaries only use actual saved fields; unavailable build/history/source statistics are visibly unavailable.

Migration 0016 adds Site and pin storage, idempotency and list snapshots without rewriting 0001–0015. A dedicated atomic Site event/audit producer uses the existing core.change.v1 envelope and metadata-only targets; it never includes draft text or credentials. Contract schemas and consumer compatibility are updated for the new `site` and `site_pins` target kinds.

Validation: real PostgreSQL/HTTP exercises authorization, owner admission, defaults, concurrent conditional writes, pin capacity/identity, replay, restart durability, archive and rollback including audit failure. Browser verification covers real API creation/save/overview/pins, retained conflict input, focus and responsive layouts. Self review is explicitly not independent review.
