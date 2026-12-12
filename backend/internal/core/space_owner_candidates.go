package core

import (
	"context"
	"net/http"
	"net/url"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func (a *API) ListSpaceOwnerCandidates(ctx context.Context, r coreapi.ListSpaceOwnerCandidatesRequestObject) (coreapi.ListSpaceOwnerCandidatesResponseObject, error) {
	return a.projectOperation(ctx, "space-owner-candidates", r.ProjectId, r)
}

func (p *projectResponse) VisitListSpaceOwnerCandidatesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (s *projectSession) listSpaceOwnerCandidates(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	space, candidate, kind := q.Get("spaceId"), q.Get("candidateId"), q.Get("kind")
	if q.Has("spaceId") {
		if _, reject, err = s.loadSpace(space, project, false); reject != nil || err != nil {
			return reject, err
		}
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if kind != "user" && kind != "team" {
		return invalid("/kind"), nil
	}
	if q.Has("candidateId") && !idPattern.MatchString(candidate) {
		return invalid("/candidateId"), nil
	}
	limit, err := pageLimit(q)
	if err != nil {
		return invalid("/limit"), nil
	}

	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	var stateDigest string
	if kind == "team" {
		if err = s.tx.QueryRow(s.ctx, `SELECT md5(COALESCE(string_agg(t.id||':'||t.name,',' ORDER BY t.id COLLATE "C"),''))
 FROM teams t WHERE t.organization_id=$1 AND ($2='' OR t.id=$2)`, p.OrganizationId, candidate).Scan(&stateDigest); err != nil {
			return nil, err
		}
	} else {
		if err = s.tx.QueryRow(s.ctx, `SELECT md5(COALESCE(string_agg(u.id||':'||u.status||':'||u.display_name,',' ORDER BY u.id COLLATE "C"),''))
 FROM organization_memberships m JOIN users u ON u.id=m.user_id
 WHERE m.organization_id=$1 AND ($2='' OR u.id=$2)`, p.OrganizationId, candidate).Scan(&stateDigest); err != nil {
			return nil, err
		}
	}
	filterDigest := keysetFilterDigest("space-owner-candidates",
		project, kind,
		strconv.FormatBool(q.Has("spaceId")), space,
		strconv.FormatBool(q.Has("candidateId")), candidate,
		stateDigest,
	)
	afterID := ""
	if q.Has("cursor") {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "space-owner-candidates", project, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	total, items, err := s.spaceOwnerCandidatesPage(p.OrganizationId, project, space, kind, candidate, afterID, limit+1)
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	var next *string
	if hasMore && len(items) > 0 {
		handle := s.encodeKeysetCursor("space-owner-candidates", project, generation, limit, filterDigest, items[len(items)-1].Id)
		next = &handle
	}
	return &projectResponse{status: 200, body: coreapi.SpaceOwnerCandidateList{Items: items, NextCursor: spaceNullable(next), Total: &total}}, nil
}

func (s *projectSession) spaceOwnerCandidatesPage(org, project, space, kind, candidate, afterID string, queryLimit int) (int, []coreapi.SpaceOwnerCandidate, error) {
	var total int
	var rows pgx.Rows
	var err error
	if kind == "team" {
		if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM teams t WHERE t.organization_id=$1 AND ($2='' OR t.id=$2)`, org, candidate).Scan(&total); err != nil {
			return 0, nil, err
		}
		rows, err = s.tx.Query(s.ctx, `SELECT t.id,t.name FROM teams t
 WHERE t.organization_id=$1 AND ($2='' OR t.id=$2) AND ($3='' OR t.id COLLATE "C" > $3 COLLATE "C")
 ORDER BY t.id COLLATE "C" LIMIT $4`, org, candidate, afterID, queryLimit)
	} else {
		if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM organization_memberships m
 JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND ($4='' OR u.id=$4)
 AND core_space_owner_user_eligible($1,$2,NULLIF($3,''),u.id)`, org, project, space, candidate).Scan(&total); err != nil {
			return 0, nil, err
		}
		rows, err = s.tx.Query(s.ctx, `SELECT u.id,u.display_name FROM organization_memberships m
 JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND ($4='' OR u.id=$4)
 AND core_space_owner_user_eligible($1,$2,NULLIF($3,''),u.id)
 AND ($5='' OR u.id COLLATE "C" > $5 COLLATE "C")
 ORDER BY u.id COLLATE "C" LIMIT $6`, org, project, space, candidate, afterID, queryLimit)
	}
	if err != nil {
		return 0, nil, err
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (coreapi.SpaceOwnerCandidate, error) {
		var item coreapi.SpaceOwnerCandidate
		err := row.Scan(&item.Id, &item.Name)
		return item, err
	})
	if items == nil {
		items = []coreapi.SpaceOwnerCandidate{}
	}
	return total, items, err
}
