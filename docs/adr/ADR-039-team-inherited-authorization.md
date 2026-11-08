Status: Accepted for P7-T001 implementation, 2026-11-08. Extends
ADR-003/020/021/028/035/037.

P7-T001 introduces Organization-level Teams and makes them a formal source of
Project and Space authorization. It keeps the four existing default roles
(`administrator`, `editor`, `reviewer`, `viewer`), keeps Collections outside
ACLs, and closes the P6-T003 placeholder for an API Definition's owner.

## Team identity

A Team belongs to exactly one Organization. Team names are unique per
Organization. A Team member must already be an Organization member; removing an
Organization membership removes that user's Team memberships. Teams never carry
Organization roles; they cannot be used to administer the enterprise back office
or allocate seats.

## Effective Project role

A user's effective Project role is the highest of:

1. the direct `project_memberships` role, and
2. every `project_team_role_grants` role whose team contains the user.

Organization membership remains the gate: a Team grant alone cannot admit a
non-Organization-member. Project visibility (project list, search, Space and
Document access, site governance actions) uses this effective role. No fifth
default role is introduced; build, activation and rollback remain restricted to
the effective Project `administrator` or the explicit Site owner.

## Space and Document

Space authorization is unchanged except for the added source:

- `inherit` keeps the effective Project role;
- `restricted` drops Project inheritance;
- direct `space_role_grants` and `space_team_role_grants` supplement the result;
  a Team Space grant only applies to team members who already have effective
  Project access.

Document authorization inherits the effective Space role unless the Document
mode is `custom`, in which case only explicit Document grants apply. This Issue
adds no Document-level Team grants; Document exceptions remain member-based.
Collections never carry grants, ACLs or publication navigation.

## Removal semantics

Sources are independent rows. Removing a direct Project membership or Space
grant does not touch Team-derived rows, and removing a Team grant does not touch
direct rows. Effective roles are recomputed from the remaining sources, so an
inherited role survives a direct-grant removal and vice versa.

## Last-administrator protection

At least one effective Project `administrator` must remain after any of these
operations:

- deleting or demoting a direct Project administrator;
- deleting or demoting a Team Project administrator grant;
- removing a member from a Team holding an administrator grant;
- deleting a Team holding an administrator grant;
- deleting an Organization membership that is the last effective administrator.

Team grants count only through members that still hold the Organization
membership. Organization-level last-administrator protection is unchanged
because Teams grant no Organization role.

## API Definition owner

`api_definitions.owner_user_id` and `owner_team_id` are nullable, mutable
management metadata. An owner user must have effective Project access (direct
or Team-derived); an owner Team must belong to the Project's Organization.
Owner fields appear on Definition management reads, create/update requests and
the admin search projection. They never enter an exact Revision, the read-only
derived contract or the publication payload, so an owner change cannot rewrite
history or an existing Publication.

## Rejected alternatives

- A Publisher or Space-owner default role. Rejected: violates the frozen four
  default roles and the existing build/activation ownership rule.
- Collection or Document ACLs. Rejected: Collections are organization aids, not
  authorization boundaries; Document exceptions stay member-based.
- Storing Team-derived roles as duplicated membership rows. Rejected: it would
  destroy source provenance and make direct-grant removal delete inheritance.
- Emitting a new event source kind for Team grants. Rejected: grant changes are
  permission events; reusing `project_membership` / `space_grant` keeps the
  projection contract unchanged and does not re-index content.
