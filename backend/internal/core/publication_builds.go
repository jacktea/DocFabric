package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// BuildAdmission rechecks current authorization and archive locks, while consuming
// an exact immutable snapshot. It never resolves latest revisions or Site draft.
// Worker uses the same Core admission under its completion transaction.
func BuildAdmission(ctx context.Context, tx pgx.Tx, principal, site, publication string) (string, error) {
	s := &projectSession{ctx: ctx, tx: tx, principal: principal}
	row, reject, err := s.buildScope(site, publication, true)
	if err != nil {
		return "", err
	}
	if reject != nil {
		if reject.status == 409 {
			return "SOURCE_ARCHIVED", nil
		}
		return "AUTHORIZATION_CHANGED", nil
	}
	var archived bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM documents d JOIN spaces sp ON sp.id=d.space_id
 WHERE d.id IN (SELECT value->>'documentId' FROM jsonb_array_elements($1::jsonb->'documents')) AND sp.lifecycle='archived')`, row.manifest).Scan(&archived)
	if err != nil {
		return "", err
	}
	if archived {
		return "SOURCE_ARCHIVED", nil
	}
	return "", nil
}

func (s *projectSession) buildScope(site, publication string, write bool) (publicationRow, *projectResponse, error) {
	var zero publicationRow
	project, reject, err := s.siteProject(site)
	if reject != nil || err != nil {
		return zero, reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return zero, reject, err
	}
	r, err := s.loadSite(site, p, write)
	if err != nil {
		return zero, nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return zero, problem("FORBIDDEN"), nil
	}
	if !idPattern.MatchString(publication) {
		return zero, invalid("/publicationId"), nil
	}
	row, err := s.loadPublication(site, publication)
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	if write && (p.Lifecycle == "archived" || r.site.Lifecycle == "archived") {
		return zero, problem("ARCHIVED"), nil
	}
	return row, nil, nil
}

const buildJSON = `SELECT jsonb_build_object('buildId',b.id,'publicationId',b.publication_id,'siteId',b.site_id,'projectId',b.project_id,
 'buildNo',b.build_no,'createdByUserId',b.created_by,'createdByDisplayName',COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=b.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=b.created_by), '已移除成员'),'createdAt',b.created_at,'updatedAt',b.updated_at,'retryOf',b.retry_of,
 'state',b.state,'history',b.history,'warnings',b.warnings,'error',b.error,
 'artifact',CASE WHEN a.build_id IS NULL THEN NULL ELSE jsonb_build_object('sha256',a.sha256,'byteSize',a.byte_size,'mediaType',a.media_type) END)
 FROM publication_builds b LEFT JOIN publication_build_artifacts a ON a.build_id=b.id`

func (s *projectSession) buildDetail(id string) (map[string]any, error) {
	var raw []byte
	err := s.tx.QueryRow(s.ctx, buildJSON+` WHERE b.id=$1`, id).Scan(&raw)
	if err != nil {
		return nil, err
	}
	var v map[string]any
	err = json.Unmarshal(raw, &v)
	return v, err
}

func (s *projectSession) createBuild(site, publication string) (*projectResponse, error) {
	row, reject, err := s.buildScope(site, publication, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if len(s.wire.body) != 1 || s.wire.body["retryOf"] == nil {
		return invalid("/retryOf"), nil
	}
	var retry *string
	if err = json.Unmarshal(s.wire.body["retryOf"], &retry); err != nil {
		return invalid("/retryOf"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var saved, raw []byte
	var oldFingerprint string
	err = s.tx.QueryRow(s.ctx, `SELECT response_body,fingerprint FROM publication_build_requests WHERE principal_id=$1 AND publication_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, publication, key).Scan(&saved, &oldFingerprint)
	if err == nil {
		if oldFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var v map[string]any
		if err = json.Unmarshal(saved, &v); err != nil {
			return nil, err
		}
		if v["buildNo"] == nil {
			if bid, ok := v["buildId"].(string); ok && bid != "" {
				var buildNo int
				if e := s.tx.QueryRow(s.ctx, `SELECT build_no FROM publication_builds WHERE id=$1 AND site_id=$2`, bid, site).Scan(&buildNo); e == nil {
					v["buildNo"] = buildNo
				}
			}
		}
		if v["createdByDisplayName"] == nil {
			if uid, ok := v["createdByUserId"].(string); ok {
				if name, e := s.resolveProjectMemberDisplayName(row.project, uid); e == nil {
					v["createdByDisplayName"] = name
				}
			}
		}
		return &projectResponse{status: 201, body: v}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	code, err := BuildAdmission(s.ctx, s.tx, s.principal, site, publication)
	if err != nil {
		return nil, err
	}
	if code != "" {
		return problem("ARCHIVED"), nil
	}
	if retry != nil {
		if !idPattern.MatchString(*retry) {
			return invalid("/retryOf"), nil
		}
		var state string
		err = s.tx.QueryRow(s.ctx, `SELECT state FROM publication_builds WHERE id=$1 AND publication_id=$2 AND site_id=$3 FOR SHARE`, *retry, publication, site).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if state != "failed" {
			return invalid("/retryOf"), nil
		}
	}
	warnings, err := publicationBuildWarnings(row.summary)
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(warnings)
	if err != nil {
		return nil, err
	}
	id := newEntityID("bld")
	var buildNo int
	if err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(build_no), 0) + 1 FROM publication_builds WHERE site_id=$1`, site).Scan(&buildNo); err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_builds(id,publication_id,site_id,project_id,build_no,created_by,metadata_version,retry_of,warnings,history)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`, id, publication, site, row.project, buildNo, s.principal, randomSecretToken(), retry, encoded)
	if err != nil {
		return nil, err
	}
	v, err := s.buildDetail(id)
	if err != nil {
		return nil, err
	}
	raw, err = json.Marshal(v)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO publication_build_requests(principal_id,publication_id,request_key,fingerprint,build_id,response_body) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(principal_id,publication_id,request_key) DO UPDATE SET fingerprint=excluded.fingerprint,build_id=excluded.build_id,response_body=excluded.response_body,completed_at=clock_timestamp()`, s.principal, publication, key, fingerprint, id, raw)
	return &projectResponse{status: 201, body: v}, err
}

func (s *projectSession) getBuild(site, id string, content bool) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/buildId"), nil
	}
	var publication string
	err := s.tx.QueryRow(s.ctx, `SELECT publication_id FROM publication_builds WHERE id=$1 AND site_id=$2`, id, site).Scan(&publication)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	_, reject, err := s.buildScope(site, publication, false)
	if reject != nil || err != nil {
		return reject, err
	}
	v, err := s.buildDetail(id)
	if err != nil {
		return nil, err
	}
	if !content {
		return &projectResponse{status: 200, body: v}, nil
	}
	if v["state"] != "succeeded" {
		return problem("BUILD_NOT_READY"), nil
	}
	var key, sha, media string
	var size int64
	err = s.tx.QueryRow(s.ctx, `SELECT object_key,sha256,byte_size,media_type FROM publication_build_artifacts WHERE build_id=$1`, id).Scan(&key, &sha, &size, &media)
	if err != nil {
		return nil, err
	}
	// The artifact is content-addressed by its committed digest, so a caller
	// holding it is answered before object storage is read.
	if notModified, done := s.notModifiedObject(sha); done {
		return notModified, nil
	}
	rawDownload := false
	if s.wire != nil && s.wire.request != nil {
		if q := s.wire.request.URL.Query(); q.Has("download") {
			switch q.Get("download") {
			case "1", "true":
				rawDownload = true
			case "0", "false":
				rawDownload = false
			default:
				return invalid("/download"), nil
			}
		} else {
			rawDownload = acceptHeaderPrefersZipOrBinary(s.wire.request.Header.Get("Accept"))
		}
	}
	// The archive is read once the transaction has committed.
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		if rawDownload {
			if streamer, ok := storage.(ObjectStreamStore); ok {
				if statter, hasStat := storage.(ObjectStatStore); hasStat {
					if _, length, statErr := statter.StatMeta(ctx, key); statErr != nil || length != size {
						return problem("STORAGE_UNAVAILABLE"), nil
					}
				}
				rc, streamErr := streamer.GetStream(ctx, key, size)
				if streamErr != nil {
					return problem("STORAGE_UNAVAILABLE"), nil
				}
				return &projectResponse{
					status:       200,
					stream:       rc,
					streamLength: size,
					contentType:  media,
					etag:         objectETag(sha),
					cacheControl: immutableCacheControl,
					headers: map[string]string{
						"Content-Disposition": contentDisposition(id + ".zip"),
						"X-DocFabric-Sha256":  sha,
					},
				}, nil
			}
			body, getErr := storage.Get(ctx, key)
			if getErr != nil || int64(len(body)) != size || digest(string(body)) != sha {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			return &projectResponse{
				status:       200,
				raw:          body,
				contentType:  media,
				etag:         objectETag(sha),
				cacheControl: immutableCacheControl,
				headers: map[string]string{
					"Content-Disposition": contentDisposition(id + ".zip"),
					"X-DocFabric-Sha256":  sha,
				},
			}, nil
		}
		body, err := storage.Get(ctx, key)
		if err != nil || int64(len(body)) != size || digest(string(body)) != sha {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		return &projectResponse{status: 200, body: map[string]any{"buildId": id, "sha256": sha, "byteSize": size, "mediaType": media, "contentBase64": base64.StdEncoding.EncodeToString(body)},
			etag: objectETag(sha), cacheControl: immutableCacheControl}, nil
	})
}

func acceptHeaderPrefersZipOrBinary(accept string) bool {
	accept = strings.ToLower(strings.TrimSpace(accept))
	if accept == "" || accept == "*/*" {
		return false
	}
	jsonPos := -1
	binPos := -1
	for i, part := range strings.Split(accept, ",") {
		media := strings.TrimSpace(strings.SplitN(part, ";", 2)[0])
		if media == "application/json" || media == "text/json" {
			if jsonPos < 0 {
				jsonPos = i
			}
		} else if media == "application/zip" || media == "application/octet-stream" {
			if binPos < 0 {
				binPos = i
			}
		}
	}
	if binPos < 0 {
		return false
	}
	return jsonPos < 0 || binPos < jsonPos
}

func (s *projectSession) listBuilds(site, publication string, q url.Values) (*projectResponse, error) {
	row, reject, err := s.buildScope(site, publication, false)
	if reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	summary := false
	if q.Has("summary") {
		switch q.Get("summary") {
		case "true":
			summary = true
		case "false":
			summary = false
		default:
			return invalid("/summary"), nil
		}
	}
	generation, err := s.projectPermissionGeneration(row.project)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("publication-build-list", publication, strconv.FormatBool(q.Has("summary")), strconv.FormatBool(summary))
	afterID := ""
	if q.Has("cursor") {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "publication-build-list", publication, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM publication_builds WHERE publication_id=$1`, publication).Scan(&total); err != nil {
		return nil, err
	}
	rows, e := s.tx.Query(s.ctx, buildJSON+` WHERE b.publication_id=$1 AND ($2='' OR b.id COLLATE "C" > $2 COLLATE "C") ORDER BY b.id COLLATE "C" LIMIT $3`, publication, afterID, limit+1)
	if e != nil {
		return nil, e
	}
	items := []map[string]any{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			rows.Close()
			return nil, err
		}
		var v map[string]any
		if err = json.Unmarshal(raw, &v); err != nil {
			rows.Close()
			return nil, err
		}
		if summary {
			delete(v, "history")
			delete(v, "warnings")
		}
		items = append(items, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	var cursor any
	if hasMore && len(items) > 0 {
		lastID, _ := items[len(items)-1]["buildId"].(string)
		cursor = s.encodeKeysetCursor("publication-build-list", publication, generation, limit, filterDigest, lastID)
	}
	return &projectResponse{status: 200, body: map[string]any{"items": items, "nextCursor": cursor, "total": total}}, nil
}

func (a *API) CreatePublicationBuild(ctx context.Context, r coreapi.CreatePublicationBuildRequestObject) (coreapi.CreatePublicationBuildResponseObject, error) {
	return a.projectOperation(ctx, "publication-build-create", r.SiteId, r.PublicationId)
}
func (a *API) ListPublicationBuilds(ctx context.Context, r coreapi.ListPublicationBuildsRequestObject) (coreapi.ListPublicationBuildsResponseObject, error) {
	return a.projectOperation(ctx, "publication-build-list", r.SiteId, r.PublicationId)
}
func (a *API) GetPublicationBuild(ctx context.Context, r coreapi.GetPublicationBuildRequestObject) (coreapi.GetPublicationBuildResponseObject, error) {
	return a.projectOperation(ctx, "publication-build-get", r.SiteId, r.BuildId)
}
func (a *API) DeletePublicationBuild(ctx context.Context, r coreapi.DeletePublicationBuildRequestObject) (coreapi.DeletePublicationBuildResponseObject, error) {
	return a.projectOperation(ctx, "publication-build-delete", r.SiteId, r.BuildId)
}
func (a *API) GetPublicationBuildContent(ctx context.Context, r coreapi.GetPublicationBuildContentRequestObject) (coreapi.GetPublicationBuildContentResponseObject, error) {
	return a.projectOperation(ctx, "publication-build-content", r.SiteId, r.BuildId)
}

func (s *projectSession) scheduleArtifactObjectCleanup(objectKeys []string) {
	if s.storage == nil || len(objectKeys) == 0 {
		return
	}
	store := s.storage
	keys := append([]string(nil), objectKeys...)
	s.afterCommit = append(s.afterCommit, func() {
		for _, k := range keys {
			if k == "" {
				continue
			}
			if err := store.Delete(context.Background(), k); err != nil {
				slog.Default().Warn("failed to delete publication build artifact object", "object_key", k, "error", err)
			}
		}
	})
}

func (s *projectSession) deleteBuildsRows(site string, buildIDs []string) ([]string, error) {
	if len(buildIDs) == 0 {
		return nil, nil
	}
	var objectKeys []string
	rows, err := s.tx.Query(s.ctx, `SELECT object_key FROM publication_build_artifacts WHERE build_id = ANY($1)`, buildIDs)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			rows.Close()
			return nil, err
		}
		objectKeys = append(objectKeys, key)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if _, err := s.tx.Exec(s.ctx, `UPDATE publication_activations SET previous_publication_id=NULL, previous_build_id=NULL WHERE site_id=$1 AND previous_build_id = ANY($2) AND NOT (build_id = ANY($2))`, site, buildIDs); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE publication_rollbacks SET previous_publication_id=NULL, previous_build_id=NULL WHERE site_id=$1 AND previous_build_id = ANY($2) AND NOT (build_id = ANY($2))`, site, buildIDs); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE publication_builds SET retry_of=NULL WHERE site_id=$1 AND retry_of = ANY($2) AND NOT (id = ANY($2))`, site, buildIDs); err != nil {
		return nil, err
	}
	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{`DELETE FROM publication_rollbacks WHERE site_id=$1 AND build_id = ANY($2)`, []any{site, buildIDs}},
		{`DELETE FROM publication_activations WHERE site_id=$1 AND build_id = ANY($2)`, []any{site, buildIDs}},
		{`DELETE FROM publication_build_intents WHERE site_id=$1 AND id = ANY($2)`, []any{site, buildIDs}},
		{`DELETE FROM publication_build_inbox WHERE build_id = ANY($1)`, []any{buildIDs}},
		{`DELETE FROM publication_build_requests WHERE build_id = ANY($1)`, []any{buildIDs}},
		{`DELETE FROM publication_build_artifacts WHERE build_id = ANY($1)`, []any{buildIDs}},
		{`DELETE FROM publication_builds WHERE site_id=$1 AND id = ANY($2)`, []any{site, buildIDs}},
	} {
		if _, err := s.tx.Exec(s.ctx, stmt.sql, stmt.args...); err != nil {
			return nil, err
		}
	}
	return objectKeys, nil
}

func (s *projectSession) deleteBuild(site, build string) (*projectResponse, error) {
	if _, reject, err := s.activationScope(site, true); reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(build) {
		return invalid("/buildId"), nil
	}
	var publicationID, state string
	err := s.tx.QueryRow(s.ctx, `SELECT publication_id, state FROM publication_builds WHERE site_id=$1 AND id=$2 FOR UPDATE`, site, build).Scan(&publicationID, &state)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	var active bool
	err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM site_activation_heads WHERE site_id=$1 AND build_id=$2)
		OR EXISTS(SELECT 1 FROM site_deactivations WHERE site_id=$1 AND build_id=$2)`, site, build).Scan(&active)
	if err != nil {
		return nil, err
	}
	if active {
		return problem("PUBLICATION_IN_USE"), nil
	}
	if state != "succeeded" && state != "failed" {
		return problem("PUBLICATION_BUILD_IN_PROGRESS"), nil
	}
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.publication_delete_confirmed', 'true', true)`); err != nil {
		return nil, err
	}
	keys, err := s.deleteBuildsRows(site, []string{build})
	if err != nil {
		return nil, err
	}
	s.scheduleArtifactObjectCleanup(keys)
	return &projectResponse{status: http.StatusNoContent}, nil
}

// PublicationAssetPath is the frozen T005 resource naming recipe.
func PublicationAssetPath(id string, version int64, media string) string {
	return assetResourcePath(id, version, media)
}
