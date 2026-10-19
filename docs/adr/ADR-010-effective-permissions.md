# ADR-010 — Effective Core permissions

- Status: Accepted
- Date: 2026-10-19
- Scope: P1-T010; implementation acceptance remains in its Issue evidence.

## Decision

The user confirmed the Document exception rule after the P1-T010 preflight:
default inheritance; custom Document permissions stop ordinary members' inherited
read/edit/review permissions and use only Document direct grants. Project
administrators retain governance. Organization roles never imply Project access.
This resolves the question in the historical P1-T010-permission-decision evidence.

An active Organization membership and an explicit Project membership are the
admission boundary. Project roles inherit into Spaces in `inherit` mode.
`restricted` Spaces retain Project administrators; other members require a Space
direct grant. Space direct grants supplement applicable inheritance. Documents
default to `inherit`; `custom` Documents use only Document grants, except Project
administrators. Removing a direct grant leaves any applicable inherited grant.
No grant can cross its owning Project. Collection, Audience and owner labels do
not participate. Team and Organization-to-Project role inheritance remain out of
scope; Organization membership is an admission check, not a source of actions.

| Role          | read | edit | submit_review | approve | manage_permissions |
| ------------- | ---- | ---- | ------------- | ------- | ------------------ |
| administrator | yes  | yes  | yes           | yes     | yes                |
| reviewer      | yes  | yes  | yes           | yes     | no                 |
| editor        | yes  | yes  | yes           | no      | no                 |
| viewer        | yes  | no   | no            | no      | no                 |

Actions are unioned from applicable sources, with deterministic source explanation.
Project administrators alone also receive `manage_project`, `build`, `activate`,
`rollback`. Scoped administrator grants never confer Project or publishing rights.
Site responsibility remains a future explicit action relationship, not a fifth
role; this task has no Site lifecycle or publishing implementation.

## Service and persistence

OpenAPI defines GET/PUT `/projects/{projectId}/permissions`, optionally scoped by
`spaceId` and/or `documentId`. Scope ownership is resolved in PostgreSQL; mismatched,
absent and invisible targets give the same 404. GET returns only the requesting
principal's sources/actions, without names or member counts. Optional `action`
checks a named action, returning 403 for a visible but insufficient scope. PUT
sets/removes one direct role and optionally changes the scope mode. It requires
effective `manage_permissions`, an unarchived scope and a strong current If-Match.
Project membership changes require Project administrator governance. Mode changes
are explicit inputs; omitted mode preserves the current mode. The response is the
actor's updated effective view; self-removal may produce a no-access view solely
as an acknowledgement of that authorized write (no object data).

Forward migration 0006 adds mode columns and generation triggers. Permission
reads/writes lock the Organization generation row for the transaction, alongside
the credential and membership checks. Grant and mode mutations invalidate list
snapshots, even revoke/regrant. Project ETags retain full represented authorization;
permission ETags additionally bind the generation, actor, scope and complete view.
CreateProject replay reauthorizes and refreshes represented authorization to avoid
returning an old administrator role after downgrade.

Last Project administrator removal/demotion is rejected, including losing the
Organization membership required to use that role. Forward database guards lock
the owning Project and count remaining eligible administrators. Existing legacy
Projects without eligible administrators are not silently assigned one; trusted
operators must repair those records. Identity credentials can still be revoked
immediately; emergency credential revocation is not blocked by administrator
protection. The invariant concerns eligible memberships, not live token count.

Existing Space/Document business operations consume the same policy boundary,
masking invisible scopes and denying unauthorized actions before their honest 501.
An allowed authorization check is not a completed edit, review or publication.
Those business operations remain owned by their separate Issues.

## Validation

Real PostgreSQL/HTTP tests cover the four roles, restricted Spaces, custom
Documents, supplementary grants/removal, cross-Project masking, last administrator
protection, concurrent changes, generation/ETag/replay changes, archive precedence,
and credential revocation. Formal generated bindings and all historical fixture
entries are preserved or extended; old migrations and evidence stay immutable.
