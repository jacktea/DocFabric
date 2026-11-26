package core

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Document-level governance and route metadata. Slug, owner and dates
// describe one Document identity and are shared by every
// Locale. The health markers are evaluated at read time on the server's UTC
// calendar date; they are deliberately not stored and never change editorial
// state, a Revision, the Site Draft or the active Publication.
var businessDatePattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)

type governanceInput struct {
	owner, slug                *string
	reviewDate, expirationDate *string
}

// projectMemberExists is the shared owner/assignee admission check used by
// createDocument and the governance replacement.
func (s *projectSession) projectMemberExists(project, user string) (bool, error) {
	var exists bool
	err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM project_memberships m JOIN projects p ON p.id=m.project_id JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=m.user_id WHERE m.project_id=$1 AND m.user_id=$2)`, project, user).Scan(&exists)
	return exists, err
}

func validBusinessDate(value string) bool {
	if !businessDatePattern.MatchString(value) {
		return false
	}
	parsed, err := time.Parse(time.DateOnly, value)
	if err != nil || parsed.Year() < 1970 || parsed.Year() > 9999 {
		return false
	}
	return parsed.Format(time.DateOnly) == value
}

func dateText(value *time.Time) string {
	if value == nil {
		return ""
	}
	return value.Format(time.DateOnly)
}

func governanceOf(r documentRow, today time.Time) coreapi.DocumentGovernance {
	todayText := today.UTC().Format(time.DateOnly)
	owner := nullable.NewNullNullable[coreapi.NullableId]()
	if r.owner != nil {
		owner = nullable.NewNullableWithValue(coreapi.NullableId(*r.owner))
	}
	review := nullable.NewNullNullable[coreapi.NullableBusinessDate]()
	reviewText := dateText(r.reviewDate)
	if r.reviewDate != nil {
		review = nullable.NewNullableWithValue(coreapi.BusinessDate{Time: *r.reviewDate})
	}
	expiration := nullable.NewNullNullable[coreapi.NullableBusinessDate]()
	expirationText := dateText(r.expirationDate)
	if r.expirationDate != nil {
		expiration = nullable.NewNullableWithValue(coreapi.BusinessDate{Time: *r.expirationDate})
	}
	return coreapi.DocumentGovernance{
		DocumentId:     coreapi.Id(r.id),
		Slug:           r.slug,
		OwnerUserId:    owner,
		ReviewDate:     review,
		ExpirationDate: expiration,
		NeedsReview:    reviewText != "" && todayText >= reviewText,
		Expired:        expirationText != "" && todayText > expirationText,
		EvaluatedOn:    coreapi.BusinessDate{Time: today.UTC()},
	}
}

// governanceETag is the write concurrency token of the stable governance
// metadata. The derived needsReview/expired/evaluatedOn annotations are
// evaluated per response and intentionally excluded, so crossing midnight
// never invalidates a client's If-Match.
func governanceETag(r documentRow) string {
	return `"` + digest(r.id+"\x00"+r.version+"\x00"+dateText(r.reviewDate)+"\x00"+dateText(r.expirationDate)+"\x00"+stringOrEmpty(r.owner)) + `"`
}

func stringOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (s *projectSession) governanceResponse(r documentRow) *projectResponse {
	return &projectResponse{status: 200, body: governanceOf(r, time.Now().UTC()), etag: governanceETag(r)}
}

func (s *projectSession) governanceInput(project string) (governanceInput, *projectResponse, error) {
	var in governanceInput
	body := s.wire.body
	for _, key := range []string{"ownerUserId", "reviewDate", "expirationDate"} {
		if _, ok := body[key]; !ok {
			return in, invalid("/" + key), nil
		}
	}
	for key := range body {
		if !slices.Contains([]string{"ownerUserId", "reviewDate", "expirationDate", "slug"}, key) {
			return in, invalid(""), nil
		}
	}
	slug, reject := requestedContentSlug(body)
	if reject != nil {
		return in, reject, nil
	}
	in.slug = slug
	if raw := body["ownerUserId"]; string(raw) != "null" {
		owner := field(body, "ownerUserId")
		if !idPattern.MatchString(owner) {
			return in, invalid("/ownerUserId"), nil
		}
		exists, err := s.projectMemberExists(project, owner)
		if err != nil {
			return in, nil, err
		}
		if !exists {
			return in, invalid("/ownerUserId"), nil
		}
		in.owner = &owner
	}
	for key, target := range map[string]**string{"reviewDate": &in.reviewDate, "expirationDate": &in.expirationDate} {
		raw := body[key]
		if string(raw) == "null" {
			continue
		}
		var value string
		if json.Unmarshal(raw, &value) != nil || !validBusinessDate(value) {
			return in, invalid("/" + key), nil
		}
		*target = &value
	}
	return in, nil, nil
}

func (s *projectSession) documentGovernance(id string, write bool) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadDocument(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if !write {
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}
		return s.governanceResponse(r), nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if r.projectArchived || r.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != governanceETag(r) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	in, reject, err := s.governanceInput(p.ProjectId)
	if reject != nil || err != nil {
		return reject, err
	}
	if in.slug == nil {
		in.slug = r.slug
	}
	// Full replacement with identical values is a no-op: no metadata_version
	// rotation, no Core change event and the same ETag.
	if stringOrEmpty(r.owner) == stringOrEmpty(in.owner) &&
		dateText(r.reviewDate) == stringOrEmpty(in.reviewDate) &&
		dateText(r.expirationDate) == stringOrEmpty(in.expirationDate) &&
		stringOrEmpty(r.slug) == stringOrEmpty(in.slug) {
		return s.governanceResponse(r), nil
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET owner_user_id=$2,review_date=$3,expiration_date=$4,metadata_version=$5,slug=$6 WHERE id=$1`,
		r.id, in.owner, in.reviewDate, in.expirationDate, version, in.slug); err != nil {
		return contentSlugWriteError(err)
	}
	r.owner, r.version, r.slug = in.owner, version, in.slug
	if in.reviewDate == nil {
		r.reviewDate = nil
	} else if parsed, e := time.Parse(time.DateOnly, *in.reviewDate); e == nil {
		r.reviewDate = &parsed
	}
	if in.expirationDate == nil {
		r.expirationDate = nil
	} else if parsed, e := time.Parse(time.DateOnly, *in.expirationDate); e == nil {
		r.expirationDate = &parsed
	}
	return s.governanceResponse(r), nil
}
