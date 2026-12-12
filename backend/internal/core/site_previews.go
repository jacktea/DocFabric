package core

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// previewBasis is runtime context, never a second long-term content format.
// The content count comes from immutable committed audit rows. All Core writes
// and these reads serialize under the existing Organization/Project locks.
type previewBasis struct {
	configuration       string
	content, permission int64
	lifecycle           string
}

func (s *projectSession) previewScope(site string, write bool) (string, *projectResponse, error) {
	project, reject, err := s.siteProject(site)
	if reject != nil || err != nil {
		return "", reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return "", reject, err
	}
	r, err := s.loadSite(site, p, write)
	if err != nil {
		return "", nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return "", problem("FORBIDDEN"), nil
	}
	if write && (p.Lifecycle == "archived" || r.site.Lifecycle == "archived") {
		return "", problem("ARCHIVED"), nil
	}
	return project, nil, nil
}

func (s *projectSession) previewBasis(site string) (previewBasis, error) {
	var b previewBasis
	var configuration string
	err := s.tx.QueryRow(s.ctx, `SELECT jsonb_build_array(s.metadata_version,
 coalesce(src.metadata_version,''),coalesce(nav.metadata_version,''),coalesce(theme.metadata_version,''))::text,
 (SELECT count(*) FROM core_change_audit a WHERE a.project_id=s.project_id
 AND a.operation NOT IN ('create','update','site-create','site-save','site-update','site-pins-replace',
 'site-sources-replace','site-navigation-replace','site-theme-replace','publication-snapshot-create','publication-build-create','site-preview-create','site-audience-confirm')),
 o.permission_generation,p.lifecycle||':'||s.lifecycle
 FROM sites s JOIN projects p ON p.id=s.project_id JOIN organizations o ON o.id=p.organization_id
 LEFT JOIN site_sources src ON src.site_id=s.id LEFT JOIN site_navigation nav ON nav.site_id=s.id
 LEFT JOIN site_theme theme ON theme.site_id=s.id WHERE s.id=$1`, site).
		Scan(&configuration, &b.content, &b.permission, &b.lifecycle)
	b.configuration = digest(configuration)
	return b, err
}

// createPreview reuses the authoritative snapshot generator inside this same
// transaction. A separate random internal key keeps the two public POST key
// namespaces independent, without giving the Worker any mutable input.
func (s *projectSession) createPreview(site string) (*projectResponse, error) {
	project, reject, err := s.previewScope(site, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if len(s.wire.body) != 0 {
		return invalid(""), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	var id string
	err = s.tx.QueryRow(s.ctx, `SELECT preview_id FROM site_preview_requests WHERE principal_id=$1 AND site_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, site, key).Scan(&id)
	if err == nil {
		return s.previewResponse(site, id, 201)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	original := s.wire
	request := original.request.Clone(s.ctx)
	request.Header.Set("Idempotency-Key", "preview-snapshot-"+randomSecretToken())
	s.wire = &projectWire{request: request, body: original.body}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','publication-snapshot-create',true)`); err != nil {
		return nil, err
	}
	snapshot, err := s.createPublication(site)
	s.wire = original
	if err != nil || snapshot.status != 201 {
		return snapshot, err
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','site-preview-create',true)`); err != nil {
		return nil, err
	}
	pub := string(snapshot.body.(coreapi.PublicationSnapshot).PublicationId)
	basis, err := s.previewBasis(site)
	if err != nil {
		return nil, err
	}
	id = newEntityID("prv")
	_, err = s.tx.Exec(s.ctx, `INSERT INTO site_previews(id,site_id,project_id,publication_id,created_by,metadata_version,configuration_digest,content_generation,permission_generation,lifecycle_context)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, id, site, project, pub, s.principal, randomSecretToken(), basis.configuration, basis.content, basis.permission, basis.lifecycle)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO site_preview_requests(principal_id,site_id,request_key,preview_id) VALUES($1,$2,$3,$4)
 ON CONFLICT(principal_id,site_id,request_key) DO UPDATE SET preview_id=excluded.preview_id,completed_at=clock_timestamp()`, s.principal, site, key, id)
	if err != nil {
		return nil, err
	}
	return s.previewResponse(site, id, 201)
}

func (s *projectSession) previewResponse(site, id string, status int) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/previewId"), nil
	}
	var publication, project, creator string
	var at time.Time
	var stored previewBasis
	err := s.tx.QueryRow(s.ctx, `SELECT publication_id,project_id,created_by,created_at,configuration_digest,content_generation,permission_generation,lifecycle_context FROM site_previews WHERE site_id=$1 AND id=$2`, site, id).
		Scan(&publication, &project, &creator, &at, &stored.configuration, &stored.content, &stored.permission, &stored.lifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	current, err := s.previewBasis(site)
	if err != nil {
		return nil, err
	}
	reasons := []string{}
	if current.configuration != stored.configuration {
		reasons = append(reasons, "site_changed")
	}
	if current.content != stored.content {
		reasons = append(reasons, "content_changed")
	}
	if current.permission != stored.permission {
		reasons = append(reasons, "authorization_changed")
	}
	if current.lifecycle != stored.lifecycle {
		reasons = append(reasons, "archived")
	}
	// Publication detail performs its own same-Site current admission as well.
	detail, err := s.getPublication(site, publication)
	if err != nil || detail.status != 200 {
		return detail, err
	}
	response := map[string]any{"previewId": id, "siteId": site, "projectId": project, "publicationId": publication, "snapshotNo": detail.body.(coreapi.PublicationSnapshotDetail).SnapshotNo, "createdByUserId": creator, "createdAt": at, "stale": len(reasons) > 0, "staleReasons": reasons, "snapshot": detail.body}
	// Load only write-once payloads from this exact preview Publication.
	rows, err := s.tx.Query(s.ctx, "SELECT content FROM publication_faq_payloads WHERE publication_id=$1 ORDER BY faq_id,locale", publication)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var faqs []json.RawMessage
	for rows.Next() {
		var content []byte
		if err := rows.Scan(&content); err != nil {
			return nil, err
		}
		faqs = append(faqs, json.RawMessage(content))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(faqs) > 0 {
		response["faqPayloads"] = faqs
	}
	return &projectResponse{status: status, body: response}, nil
}

// listPreviews returns the Site's immutable preview records with per-read
// derived staleness as identity summaries. The frozen snapshot bodies stay on
// the single-preview read; this list never resolves drafts or activates.
func (s *projectSession) listPreviews(site string) (*projectResponse, error) {
	_, reject, err := s.previewScope(site, false)
	if reject != nil || err != nil {
		return reject, err
	}
	current, err := s.previewBasis(site)
	if err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT sp.id,sp.publication_id,p.snapshot_no,sp.project_id,sp.created_by,sp.created_at,sp.configuration_digest,sp.content_generation,sp.permission_generation,sp.lifecycle_context FROM site_previews sp JOIN publications p ON p.id=sp.publication_id WHERE sp.site_id=$1 ORDER BY sp.id COLLATE "C"`, site)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.SitePreviewSummary{}
	for rows.Next() {
		var id, publication, project, creator string
		var snapshotNo int
		var at time.Time
		var stored previewBasis
		if err = rows.Scan(&id, &publication, &snapshotNo, &project, &creator, &at, &stored.configuration, &stored.content, &stored.permission, &stored.lifecycle); err != nil {
			return nil, err
		}
		reasons := []coreapi.SitePreviewSummaryStaleReasons{}
		if current.configuration != stored.configuration {
			reasons = append(reasons, coreapi.SitePreviewSummaryStaleReasonsSiteChanged)
		}
		if current.content != stored.content {
			reasons = append(reasons, coreapi.SitePreviewSummaryStaleReasonsContentChanged)
		}
		if current.permission != stored.permission {
			reasons = append(reasons, coreapi.SitePreviewSummaryStaleReasonsAuthorizationChanged)
		}
		if current.lifecycle != stored.lifecycle {
			reasons = append(reasons, coreapi.SitePreviewSummaryStaleReasonsArchived)
		}
		items = append(items, coreapi.SitePreviewSummary{PreviewId: coreapi.Id(id), SiteId: coreapi.Id(site), ProjectId: coreapi.Id(project), PublicationId: coreapi.Id(publication), SnapshotNo: &snapshotNo, CreatedAt: at, CreatedByUserId: coreapi.Id(creator), Stale: len(reasons) > 0, StaleReasons: reasons})
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.SitePreviewSummaryList{Items: items}}, nil
}

func (s *projectSession) getPreview(site, id string, build bool) (*projectResponse, error) {
	_, reject, err := s.previewScope(site, build)
	if reject != nil || err != nil {
		return reject, err
	}
	result, err := s.previewResponse(site, id, 200)
	if err != nil || result.status != 200 || !build {
		return result, err
	}
	if len(s.wire.body) != 0 {
		return invalid(""), nil
	}
	value := result.body.(map[string]any)
	if value["stale"].(bool) {
		return problem("PREVIEW_STALE"), nil
	}
	// Admission is checked again before replaying any previous queue response.
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','publication-build-create',true)`); err != nil {
		return nil, err
	}
	original := s.wire
	s.wire = &projectWire{request: original.request, body: map[string]json.RawMessage{"retryOf": json.RawMessage("null")}}
	defer func() { s.wire = original }()
	return s.createBuild(site, value["publicationId"].(string))
}

// previewAsset checks the preview's exact resource set, never a latest version.
func (s *projectSession) previewAsset(site, preview, asset string) (*projectResponse, error) {
	_, reject, err := s.previewScope(site, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(preview) {
		return invalid("/previewId"), nil
	}
	if !idPattern.MatchString(asset) {
		return invalid("/assetId"), nil
	}
	var publication string
	err = s.tx.QueryRow(s.ctx, `SELECT publication_id FROM site_previews WHERE id=$1 AND site_id=$2`, preview, site).Scan(&publication)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	row, err := s.loadPublication(site, publication)
	if err != nil {
		return nil, err
	}
	var manifest struct {
		Assets []struct {
			AssetID  string `json:"assetId"`
			Version  int    `json:"version"`
			Resource struct {
				MediaType string `json:"mediaType"`
				SHA       string `json:"sha256"`
			} `json:"resource"`
		} `json:"assets"`
	}
	if err = json.Unmarshal(row.manifest, &manifest); err != nil {
		return nil, err
	}
	for _, pin := range manifest.Assets {
		if pin.AssetID != asset {
			continue
		}
		v, key, err := scanAssetVersion(s.tx.QueryRow(s.ctx, selectAssetVersion+" WHERE asset_id=$1 AND version=$2", asset, pin.Version))
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		if err != nil {
			return nil, err
		}
		// The pinned version is content-addressed by its committed digest, so
		// a caller holding it is answered before object storage is read.
		if notModified, done := s.notModifiedObject(v.Sha256); done {
			return notModified, nil
		}
		// The bytes are read once the transaction has committed.
		return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
			data, err := storage.Get(ctx, key)
			if err != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			hash := sha256.Sum256(data)
			if len(data) != v.ByteSize || v.MediaType != pin.Resource.MediaType || v.Sha256 != pin.Resource.SHA || hex.EncodeToString(hash[:]) != pin.Resource.SHA {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			return &projectResponse{status: 200, body: coreapi.AssetVersionContent{AssetId: v.AssetId, Version: v.Version, MediaType: v.MediaType, ByteSize: v.ByteSize, Sha256: v.Sha256, CreatedAt: v.CreatedAt, Content: base64.StdEncoding.EncodeToString(data)},
				etag: objectETag(v.Sha256), cacheControl: immutableCacheControl}, nil
		})
	}
	return problem("NOT_FOUND"), nil
}

func (a *API) CreateSitePreview(ctx context.Context, r coreapi.CreateSitePreviewRequestObject) (coreapi.CreateSitePreviewResponseObject, error) {
	return a.projectOperation(ctx, "site-preview-create", r.SiteId, nil)
}
func (a *API) GetSitePreviews(ctx context.Context, r coreapi.GetSitePreviewsRequestObject) (coreapi.GetSitePreviewsResponseObject, error) {
	return a.projectOperation(ctx, "site-preview-list", r.SiteId, nil)
}
func (a *API) GetSitePreview(ctx context.Context, r coreapi.GetSitePreviewRequestObject) (coreapi.GetSitePreviewResponseObject, error) {
	return a.projectOperation(ctx, "site-preview-get", r.SiteId, r.PreviewId)
}
func (a *API) CreateSitePreviewBuild(ctx context.Context, r coreapi.CreateSitePreviewBuildRequestObject) (coreapi.CreateSitePreviewBuildResponseObject, error) {
	return a.projectOperation(ctx, "site-preview-build", r.SiteId, r.PreviewId)
}
func (a *API) GetSitePreviewAssetContent(ctx context.Context, r coreapi.GetSitePreviewAssetContentRequestObject) (coreapi.GetSitePreviewAssetContentResponseObject, error) {
	return a.projectOperation(ctx, "site-preview-asset", r.SiteId, []string{r.PreviewId, r.AssetId})
}
