package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func (a *API) GetLatestAssetCleanup(ctx context.Context, r coreapi.GetLatestAssetCleanupRequestObject) (coreapi.GetLatestAssetCleanupResponseObject, error) {
	return a.projectOperation(ctx, "asset-cleanup-latest", r.ProjectId, nil)
}

func (a *API) StartAssetCleanup(ctx context.Context, r coreapi.StartAssetCleanupRequestObject) (coreapi.StartAssetCleanupResponseObject, error) {
	return a.projectOperation(ctx, "asset-cleanup-start", r.ProjectId, nil)
}

func (a *API) GetAssetCleanup(ctx context.Context, r coreapi.GetAssetCleanupRequestObject) (coreapi.GetAssetCleanupResponseObject, error) {
	return a.projectOperation(ctx, "asset-cleanup-get", r.ProjectId, r.JobId)
}

func (a *API) ActOnAssetCleanup(ctx context.Context, r coreapi.ActOnAssetCleanupRequestObject) (coreapi.ActOnAssetCleanupResponseObject, error) {
	return a.projectOperation(ctx, "asset-cleanup-act", r.ProjectId, r.JobId)
}

func (s *projectSession) assetCleanup(operation, project, id string, query url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	write := operation == "asset-cleanup-start" || operation == "asset-cleanup-act"
	if write && p.Lifecycle == "archived" && !(operation == "asset-cleanup-act" && field(s.wire.body, "action") == "retry") {
		return problem("ARCHIVED"), nil
	}

	status := http.StatusOK
	switch operation {
	case "asset-cleanup-start":
		id, reject, err = s.startAssetCleanup(project)
		if reject != nil || err != nil {
			return reject, err
		}
		status = http.StatusAccepted
	case "asset-cleanup-latest":
		err = s.tx.QueryRow(s.ctx, `SELECT id FROM asset_cleanup_jobs WHERE project_id=$1
 ORDER BY (state IN ('scanning','awaiting_confirmation','running','failed')) DESC, started_at DESC,id DESC LIMIT 1`, project).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return &projectResponse{status: http.StatusNoContent}, nil
		}
		if err != nil {
			return nil, err
		}
	case "asset-cleanup-get", "asset-cleanup-act":
		if !idPattern.MatchString(id) {
			return invalid("/jobId"), nil
		}
	}
	after := query.Get("after")
	if query.Has("after") && !idPattern.MatchString(after) {
		return invalid("/after"), nil
	}
	if operation == "asset-cleanup-act" {
		if reject, err = s.actOnAssetCleanup(project, id); reject != nil || err != nil {
			return reject, err
		}
	}
	job, err := s.readAssetCleanup(project, id, after)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: status, body: job}, nil
}

func (s *projectSession) startAssetCleanup(project string) (string, *projectResponse, error) {
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return "", reject, err
	}
	var id string
	err = s.tx.QueryRow(s.ctx, `SELECT job_id FROM asset_cleanup_requests
 WHERE project_id=$1 AND principal_id=$2 AND request_key=$3`, project, s.principal, key).Scan(&id)
	if err == nil {
		return id, nil, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", nil, err
	}
	// loadProject holds the Organization permission lock, so concurrent start
	// requests cannot both see an empty active set.
	err = s.tx.QueryRow(s.ctx, `SELECT id FROM asset_cleanup_jobs
 WHERE project_id=$1 AND state IN ('scanning','awaiting_confirmation','running','failed')`, project).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		id = "ac_" + randomToken()
		_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_cleanup_jobs(id,project_id,started_by) VALUES ($1,$2,$3)`, id, project, s.principal)
	}
	if err != nil {
		return "", nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_cleanup_requests(project_id,principal_id,request_key,job_id)
 VALUES ($1,$2,$3,$4)`, project, s.principal, key, id)
	return id, nil, err
}

func (s *projectSession) actOnAssetCleanup(project, id string) (*projectResponse, error) {
	var state string
	var confirmed bool
	err := s.tx.QueryRow(s.ctx, `SELECT state,confirmed_at IS NOT NULL FROM asset_cleanup_jobs
 WHERE project_id=$1 AND id=$2 FOR NO KEY UPDATE NOWAIT`, project, id).Scan(&state, &confirmed)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) && pgerr.Code == "55P03" {
		return problem("ASSET_CLEANUP_STATE"), nil
	}
	if err != nil {
		return nil, err
	}
	action := field(s.wire.body, "action")
	if len(s.wire.body) != 1 {
		return invalid("/action"), nil
	}
	switch action {
	case "confirm":
		if confirmed {
			return nil, nil
		}
		if state == "awaiting_confirmation" {
			_, err = s.tx.Exec(s.ctx, `UPDATE asset_cleanup_jobs SET state='running',confirmed_by=$2,
 confirmed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1`, id, s.principal)
			return nil, err
		}
	case "cancel":
		if state == "cancelled" {
			return nil, nil
		}
		if state == "scanning" || state == "awaiting_confirmation" {
			_, err = s.tx.Exec(s.ctx, `UPDATE asset_cleanup_jobs SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1`, id)
			return nil, err
		}
	case "retry":
		if confirmed && (state == "running" || state == "completed") {
			return nil, nil
		}
		if state == "failed" {
			_, err = s.tx.Exec(s.ctx, `UPDATE asset_cleanup_objects SET attempts=0,available_at=clock_timestamp()
 WHERE job_id=$1 AND deleted_at IS NULL AND attempts=3`, id)
			if err != nil {
				return nil, err
			}
			_, err = s.tx.Exec(s.ctx, `UPDATE asset_cleanup_candidates SET state='reclaiming',finished_at=NULL
 WHERE job_id=$1 AND state='failed'`, id)
			if err != nil {
				return nil, err
			}
			_, err = s.tx.Exec(s.ctx, `UPDATE asset_cleanup_jobs SET state='running',updated_at=clock_timestamp() WHERE id=$1`, id)
			return nil, err
		}
	default:
		return invalid("/action"), nil
	}
	return problem("ASSET_CLEANUP_STATE"), nil
}

func (s *projectSession) readAssetCleanup(project, id, after string) (coreapi.AssetCleanupJob, error) {
	job := coreapi.AssetCleanupJob{
		JobId: id, Candidates: []coreapi.AssetCleanupCandidate{}, NextAfter: nullable.NewNullNullable[string](),
	}
	// Read counts and the page in the same statement snapshot.
	var page []coreapi.AssetCleanupCandidate
	err := s.tx.QueryRow(s.ctx, `SELECT j.state,j.scanned_count,
 CASE WHEN j.state='scanning' THEN 0 ELSE totals.candidates END,
 totals.deleted,totals.skipped,totals.failed,
 CASE WHEN j.state='scanning' THEN '[]'::jsonb ELSE page.items END
 FROM asset_cleanup_jobs j
 CROSS JOIN LATERAL (
   SELECT count(*) AS candidates,count(*) FILTER (WHERE state='deleted') AS deleted,
     count(*) FILTER (WHERE state='skipped') AS skipped,count(*) FILTER (WHERE state='failed') AS failed
   FROM asset_cleanup_candidates WHERE job_id=j.id
 ) totals
 CROSS JOIN LATERAL (
   SELECT coalesce(jsonb_agg(jsonb_build_object('assetId',asset_id,'name',name,'state',state)
     ORDER BY asset_id), '[]'::jsonb) AS items
   FROM (SELECT asset_id,name,state FROM asset_cleanup_candidates
     WHERE job_id=j.id AND asset_id>$3 ORDER BY asset_id LIMIT 51) c
 ) page
 WHERE j.project_id=$1 AND j.id=$2`, project, id, after).Scan(
		&job.State, &job.ScannedCount, &job.CandidateCount, &job.DeletedCount,
		&job.SkippedCount, &job.FailedCount, &page)
	if err == nil && len(page) > 0 {
		job.Candidates = page
		if len(page) > 50 {
			job.Candidates = page[:50]
			job.NextAfter = nullable.NewNullableWithValue(page[49].AssetId)
		}
	}
	return job, err
}
