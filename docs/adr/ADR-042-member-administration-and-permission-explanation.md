Status: Accepted for P7-T002 implementation, 2026-11-08. Extends
ADR-039 (Team inheritance), ADR-040 (Organization identity), ADR-010 (effective
Core permissions).

P7-T002 adds the missing administration surface for Organization membership and
a read-only explanation of a user's effective permissions. It reuses the four
default roles (`administrator`, `editor`, `reviewer`, `viewer`), keeps
Collections outside ACLs, and adds no invitation or JIT provisioning state
machine.

## Organization membership is the admission gate

`organization_memberships` grants admission to the enterprise back office. The
Organization role is one of the four default roles and only governs that back
office. It never becomes a Project role: a user with Organization role `editor`
and no Project source has no Project actions, and an Organization `administrator`
does not thereby administer Projects. Project and Space authorization continue
to follow ADR-039 and ADR-010.

Membership administration:

- every Organization member may read the roster;
- only an Organization `administrator` may add, update or remove members;
- adding a member requires an existing identity (`users` row); the operation is
  an admission grant, not an invitation. Invitation email, SCIM, JIT user
  creation and organization discovery remain non-goals of ADR-040;
- a duplicate membership returns `409 MEMBERSHIP_EXISTS`;
- role updates require `If-Match` and rotate the membership ETag;
- removing a membership also removes that user's Team memberships, direct
  Project memberships and direct Space/Document grants, because every one of
  them is scoped by Organization admission. Team grants and roster rows remain
  untouched: they are derived from the Team's own membership, which was just
  removed for this user only.

## Last Organization administrator

At least one Organization membership with role `administrator` must remain.
Demoting or removing the only one returns `409 LAST_ADMINISTRATOR`. The check is
enforced server-side inside the same transaction; the UI mirror is explanatory
only and never the enforcement point.

## Effective permission explanation

`GET /projects/{projectId}/permissions/explain` requires an effective
`manage_permissions` role in the requested scope. It returns:

- the target's Organization admission role;
- the effective Project role (nullable when Project access is blocked);
- the effective action set;
- one source per contributing row, tagged `organization`, `direct` or `team`
  with its scope (`organization`, `project`, `space`, `document`), scope id,
  role, `inherited` flag and Team identity for team rows;
- the direct role at the requested scope (nullable), so administrators can see
  what a direct-grant removal would drop;
- a `blockedReason` (`NOT_ORGANIZATION_MEMBER`, `NO_PROJECT_ACCESS`,
  `SPACE_RESTRICTED`, `DOCUMENT_CUSTOM`) when no action survives;
- `lastAdministrator` when the target is the only effective Project
  administrator.

Source independence is unchanged: the explanation is recomputed from remaining
rows, so removing a direct grant never removes a Team-derived source and vice
versa. The Organization source is always marked non-inherited and only explains
admission.

Masking and errors:

- a target who is not an Organization member and a scope the caller cannot see
  are both `404`, so the endpoint does not reveal membership or scope existence;
- a caller without effective `manage_permissions` is `403`;
- invalid ids are `422`;
- the endpoint is read-only and never mutates permissions.

## Consequences

- Organization role and Project role stay disjoint; the explanation schema makes
  the distinction explicit instead of inferring it.
- Removing a membership is a full admission revocation, not just a roster edit;
  operators must expect direct grants and Team memberships to disappear for that
  user while Team roster counts for other members remain.
- No table or migration is added: the roster uses existing membership tables and
  the existing Team / grant tables.
- The explanation is a projection; it is not an ACL and must not be used to
  pre-compute enforcement decisions on the client.

## Alternatives considered

- Treating Organization `administrator` as a Project `administrator`: rejected
  because ADR-039/040 and the frozen product rules separate enterprise
  administration from Project authorization.
- Keeping direct grants after Organization membership removal: rejected because
  the grants are only meaningful under Organization admission; leaving them
  behind would create unreachable rows that reappear on re-admission.
- Adding an invitation state machine: rejected as an explicit ADR-040 non-goal;
  the contract only admits existing identities.
- Returning every candidate user to explain permissions: rejected to avoid
  cross-Organization title and count leakage; the caller names one target.

## Follow-ups

- Invitation email, SCIM and JIT provisioning are out of scope.
- P7-T006 may consume the explanation projection for governance reporting; it
  must still enforce permissions server-side.
