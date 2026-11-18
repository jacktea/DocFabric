package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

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

	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	expiry := time.Now().Add(15 * time.Minute)
	var ids, page []string
	offset := 0
	if q.Has("cursor") {
		err = s.tx.QueryRow(s.ctx, `SELECT ids,page_offset,expires_at FROM space_owner_candidate_snapshots
 WHERE handle=$1 AND principal_id=$2 AND project_id=$3 AND permission_generation=$4 AND kind=$5
 AND space_id IS NOT DISTINCT FROM NULLIF($6,'') AND candidate_id IS NOT DISTINCT FROM NULLIF($7,'')
 AND page_limit=$8 AND expires_at>clock_timestamp()`, q.Get("cursor"), s.principal, project, generation,
			kind, space, candidate, limit).Scan(&ids, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if offset < 1 || offset >= len(ids) {
			return problem("INVALID_CURSOR"), nil
		}
		page = ids[offset:min(offset+limit, len(ids))]
	}
	items, err := s.spaceOwnerCandidates(p.OrganizationId, project, space, kind, candidate, page)
	if err != nil {
		return nil, err
	}
	if page == nil {
		for _, item := range items {
			ids = append(ids, item.Id)
		}
		items = items[:min(limit, len(items))]
	} else if len(items) != len(page) {
		// Account disablement or Team deletion can remove an item even when
		// its permission generation did not change. Never serve cached names.
		return problem("INVALID_CURSOR"), nil
	}
	var next *string
	if end := offset + len(items); end < len(ids) {
		handle := randomSecretToken()
		_, err = s.tx.Exec(s.ctx, `INSERT INTO space_owner_candidate_snapshots
 (handle,principal_id,project_id,permission_generation,kind,space_id,candidate_id,page_limit,ids,page_offset,expires_at)
 VALUES($1,$2,$3,$4,$5,NULLIF($6,''),NULLIF($7,''),$8,$9,$10,$11)`,
			handle, s.principal, project, generation, kind, space, candidate, limit, ids, end, expiry)
		if err != nil {
			return nil, err
		}
		next = &handle
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM space_owner_candidate_snapshots WHERE expires_at<=clock_timestamp()")
	return &projectResponse{status: 200, body: coreapi.SpaceOwnerCandidateList{Items: items, NextCursor: spaceNullable(next)}}, err
}

func (s *projectSession) spaceOwnerCandidates(org, project, space, kind, candidate string, ids []string) ([]coreapi.SpaceOwnerCandidate, error) {
	var rows pgx.Rows
	var err error
	if kind == "team" {
		rows, err = s.tx.Query(s.ctx, `SELECT t.id,t.name FROM teams t
 WHERE t.organization_id=$1 AND ($2='' OR t.id=$2) AND ($3::text[] IS NULL OR t.id=ANY($3))
 ORDER BY t.id COLLATE "C"`, org, candidate, ids)
	} else {
		rows, err = s.tx.Query(s.ctx, `SELECT u.id,u.display_name FROM organization_memberships m
 JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND ($4='' OR u.id=$4)
 AND ($5::text[] IS NULL OR u.id=ANY($5))
 AND core_space_owner_user_eligible($1,$2,NULLIF($3,''),u.id)
 ORDER BY u.id COLLATE "C"`, org, project, space, candidate, ids)
	}
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (coreapi.SpaceOwnerCandidate, error) {
		var item coreapi.SpaceOwnerCandidate
		err := row.Scan(&item.Id, &item.Name)
		return item, err
	})
	// Keep the empty result an array on the wire.
	if items == nil {
		items = []coreapi.SpaceOwnerCandidate{}
	}
	return items, err
}
