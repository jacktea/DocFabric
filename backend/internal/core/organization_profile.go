package core

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	organizationProfileGet    = "organization-profile-get"
	organizationProfileUpdate = "organization-profile-update"
)

func organizationProfileETag(profile coreapi.OrganizationProfile, version string) string {
	return `"` + etagFromJSON(version, profile) + `"`
}

func (s *projectSession) organizationProfile(id string, write bool) (*projectResponse, error) {
	mode := AccessRead
	if write {
		// The PATCH UPDATEs the organizations row and needs its exclusive lock
		// from the start, exactly like an ACL trigger would.
		mode = AccessACLWrite
	}
	// Keep the current admission, role and metadata condition under the same
	// Organization row lock used by membership mutations.
	orgScope, reject, err := s.openOrgScope(id, mode)
	if reject != nil || err != nil {
		return reject, err
	}
	role := orgScope.Role
	// Re-read the credential under the Organization lock. Membership removal
	// may have cascaded the session while the request waited for that lock.
	auth, reject, err := s.authenticate(s.wire.request)
	if reject != nil || err != nil {
		return reject, err
	}
	if auth.UserID != s.principal || derefString(auth.OrganizationScope) != derefString(s.auth.OrganizationScope) {
		return problem("UNAUTHENTICATED"), nil
	}
	if auth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if write && role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	profile := coreapi.OrganizationProfile{OrganizationId: id}
	profile.Authorization.PrincipalId = s.principal
	profile.Authorization.Role = coreapi.PermissionRole(role)
	var version string
	if err := s.tx.QueryRow(s.ctx, "SELECT name,description,metadata_version FROM organizations WHERE id=$1", id).
		Scan(&profile.Name, &profile.Description, &version); err != nil {
		return nil, err
	}
	tag := organizationProfileETag(profile, version)
	if !write {
		return &projectResponse{status: 200, body: profile, etag: tag}, nil
	}

	next := profile
	if reject := applyOrganizationProfilePatch(&next, s.wire.body); reject != nil {
		return reject, nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if next.Name == profile.Name && next.Description == profile.Description {
		return &projectResponse{status: 200, body: profile, etag: tag}, nil
	}
	if err := s.tx.QueryRow(s.ctx, `UPDATE organizations SET name=$2,description=$3 WHERE id=$1
 RETURNING metadata_version`, id, next.Name, next.Description).Scan(&version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: next, etag: organizationProfileETag(next, version)}, nil
}

func applyOrganizationProfilePatch(profile *coreapi.OrganizationProfile, body map[string]json.RawMessage) *projectResponse {
	if len(body) == 0 {
		return invalid("")
	}
	for key, raw := range body {
		if key != "name" && key != "description" {
			return invalid("")
		}
		var value *string
		if !utf8.Valid(raw) || json.Unmarshal(raw, &value) != nil || value == nil || strings.ContainsRune(*value, 0) {
			return invalid("/" + key)
		}
		trimmed := strings.TrimSpace(*value)
		switch key {
		case "name":
			if trimmed == "" || utf8.RuneCountInString(*value) > 200 {
				return invalid("/name")
			}
			profile.Name = trimmed
		case "description":
			if utf8.RuneCountInString(*value) > 2000 {
				return invalid("/description")
			}
			profile.Description = *value
			if trimmed == "" {
				profile.Description = ""
			}
		}
	}
	return nil
}

func (a *API) GetOrganizationProfile(ctx context.Context, r coreapi.GetOrganizationProfileRequestObject) (coreapi.GetOrganizationProfileResponseObject, error) {
	return a.projectOperation(ctx, organizationProfileGet, r.OrganizationId, r)
}

func (a *API) UpdateOrganizationProfile(ctx context.Context, r coreapi.UpdateOrganizationProfileRequestObject) (coreapi.UpdateOrganizationProfileResponseObject, error) {
	return a.projectOperation(ctx, organizationProfileUpdate, r.OrganizationId, r)
}

func (p *projectResponse) VisitGetOrganizationProfileResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUpdateOrganizationProfileResponse(w http.ResponseWriter) error {
	return p.write(w)
}
