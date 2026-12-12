package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"log/slog"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

const (
	opMermaidCacheMissing = "mermaid-cache-missing"
	opMermaidCachePut     = "mermaid-cache-put"

	mermaidCacheMaxHashes = 200
	mermaidCacheMaxPut    = 20
	mermaidCacheMaxDim    = 16384
	// mermaidCacheCleanupTimeout bounds the compensating object delete that
	// runs after the request transaction failed.
	mermaidCacheCleanupTimeout = 10 * time.Second
)

// FindMissingMermaidRenders implements StrictServerInterface for probing
// uncached Mermaid blocks within a Project scope or hash list.
func (a *API) FindMissingMermaidRenders(ctx context.Context, r coreapi.FindMissingMermaidRendersRequestObject) (coreapi.FindMissingMermaidRendersResponseObject, error) {
	return a.projectOperation(ctx, opMermaidCacheMissing, r.ProjectId, r)
}

// PutMermaidRenderCache implements StrictServerInterface for persisting
// browser-rendered light-theme PNG diagrams keyed by canonical source sha256.
func (a *API) PutMermaidRenderCache(ctx context.Context, r coreapi.PutMermaidRenderCacheRequestObject) (coreapi.PutMermaidRenderCacheResponseObject, error) {
	return a.projectOperation(ctx, opMermaidCachePut, r.ProjectId, r)
}

func jsonFieldNonNull(body map[string]json.RawMessage, key string) (json.RawMessage, bool) {
	raw, ok := body[key]
	if !ok || len(raw) == 0 || string(raw) == "null" {
		return nil, false
	}
	return raw, true
}

func (s *projectSession) findMissingMermaidRenders(projectID string) (*projectResponse, error) {
	allowed := map[string]bool{
		"documentId":  true,
		"spaceId":     true,
		"rootNodeId":  true,
		"locale":      true,
		"source":      true,
		"revision":    true,
		"contentMode": true,
		"hashes":      true,
	}
	for key := range s.wire.body {
		if !allowed[key] {
			return invalid("/" + key), nil
		}
	}

	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		return reject, err
	}

	hashesRaw, hasHashes := jsonFieldNonNull(s.wire.body, "hashes")
	docRaw, hasDoc := jsonFieldNonNull(s.wire.body, "documentId")
	spaceRaw, hasSpace := jsonFieldNonNull(s.wire.body, "spaceId")

	modeCount := 0
	if hasHashes {
		modeCount++
	}
	if hasDoc {
		modeCount++
	}
	if hasSpace {
		modeCount++
	}
	if modeCount != 1 {
		return invalid(""), nil
	}

	if hasHashes {
		for _, forbidden := range []string{"rootNodeId", "locale", "source", "revision", "contentMode"} {
			if _, ok := jsonFieldNonNull(s.wire.body, forbidden); ok {
				return invalid("/" + forbidden), nil
			}
		}
		var hashes []string
		if json.Unmarshal(hashesRaw, &hashes) != nil || len(hashes) == 0 || len(hashes) > mermaidCacheMaxHashes {
			return invalid("/hashes"), nil
		}
		seen := make(map[string]bool, len(hashes))
		unique := make([]string, 0, len(hashes))
		for idx, h := range hashes {
			if !sha256Pattern.MatchString(h) {
				return invalid(fmt.Sprintf("/hashes/%d", idx)), nil
			}
			if !seen[h] {
				seen[h] = true
				unique = append(unique, h)
			}
		}
		cached, err := s.existingMermaidCacheHashes(projectID, unique)
		if err != nil {
			return nil, err
		}
		items := make([]coreapi.MermaidRenderMissingItem, 0, len(unique))
		for _, h := range unique {
			if !cached[h] {
				items = append(items, coreapi.MermaidRenderMissingItem{CodeSha256: h})
			}
		}
		return &projectResponse{status: 200, body: coreapi.MermaidRenderMissingResponse{Items: items}}, nil
	}

	if hasDoc {
		for _, forbidden := range []string{"rootNodeId", "contentMode"} {
			if _, ok := jsonFieldNonNull(s.wire.body, forbidden); ok {
				return invalid("/" + forbidden), nil
			}
		}
		var docID string
		if json.Unmarshal(docRaw, &docID) != nil || !idPattern.MatchString(docID) {
			return invalid("/documentId"), nil
		}
		localeRaw, ok := jsonFieldNonNull(s.wire.body, "locale")
		if !ok {
			return invalid("/locale"), nil
		}
		locale, reject := parseRequiredLocale(localeRaw, "/locale")
		if reject != nil {
			return reject, nil
		}
		srcRaw, ok := jsonFieldNonNull(s.wire.body, "source")
		if !ok {
			return invalid("/source"), nil
		}
		var basis string
		if json.Unmarshal(srcRaw, &basis) != nil || !documentExportSources[basis] {
			return invalid("/source"), nil
		}
		var rev int64
		if revRaw, hasRev := jsonFieldNonNull(s.wire.body, "revision"); hasRev {
			if basis != "revision" {
				return invalid("/revision"), nil
			}
			if json.Unmarshal(revRaw, &rev) != nil || rev < 1 {
				return invalid("/revision"), nil
			}
		} else if basis == "revision" {
			return invalid("/revision"), nil
		}

		row, reject, err := s.loadDocument(docID, false)
		if reject != nil || err != nil {
			return reject, err
		}
		if row.project != projectID {
			return problem("NOT_FOUND"), nil
		}
		loader := source.New(s.tx, nil, projectID, s.principal, locale, transfer.ContentModeLatestDraft)
		bundle, err := loader.SingleBundle(s.ctx, source.DocumentMeta{
			DocumentID: row.id, ProjectID: row.project, SpaceID: row.space,
			Slug: derefString(row.slug), Role: row.role(),
		}, basis, rev)
		if err != nil {
			if errors.Is(err, transfer.ErrEmptyScope) {
				return &projectResponse{status: 200, body: coreapi.MermaidRenderMissingResponse{Items: []coreapi.MermaidRenderMissingItem{}}}, nil
			}
			return exportSourceFailure(err)
		}
		return s.filterMissingMermaidRefs(projectID, transfer.CollectUniqueMermaidDiagrams(bundle))
	}

	// Space / subtree scope.
	for _, forbidden := range []string{"source", "revision"} {
		if _, ok := jsonFieldNonNull(s.wire.body, forbidden); ok {
			return invalid("/" + forbidden), nil
		}
	}
	var spaceID string
	if json.Unmarshal(spaceRaw, &spaceID) != nil || !idPattern.MatchString(spaceID) {
		return invalid("/spaceId"), nil
	}
	localeRaw, ok := jsonFieldNonNull(s.wire.body, "locale")
	if !ok {
		return invalid("/locale"), nil
	}
	locale, reject := parseRequiredLocale(localeRaw, "/locale")
	if reject != nil {
		return reject, nil
	}
	modeRaw, ok := jsonFieldNonNull(s.wire.body, "contentMode")
	if !ok {
		return invalid("/contentMode"), nil
	}
	var modeStr string
	if json.Unmarshal(modeRaw, &modeStr) != nil || (modeStr != string(transfer.ContentModeApproved) && modeStr != string(transfer.ContentModeLatestDraft)) {
		return invalid("/contentMode"), nil
	}
	var rootNodeID string
	if rootRaw, hasRoot := jsonFieldNonNull(s.wire.body, "rootNodeId"); hasRoot {
		if json.Unmarshal(rootRaw, &rootNodeID) != nil || !idPattern.MatchString(rootNodeID) {
			return invalid("/rootNodeId"), nil
		}
	}
	spaceProj, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	if spaceProj != projectID {
		return problem("NOT_FOUND"), nil
	}
	loader := source.New(s.tx, nil, projectID, s.principal, locale, transfer.ContentMode(modeStr))
	spaceRole, err := loader.SpaceRole(s.ctx, spaceID)
	if err != nil {
		return exportSourceFailure(err)
	}
	if spaceRole == "" {
		return problem("NOT_FOUND"), nil
	}
	if !canBulkExport(spaceRole) {
		return problem("FORBIDDEN"), nil
	}
	bundle, err := loader.SpaceBundle(s.ctx, spaceID, rootNodeID)
	if err != nil {
		if errors.Is(err, transfer.ErrEmptyScope) {
			return &projectResponse{status: 200, body: coreapi.MermaidRenderMissingResponse{Items: []coreapi.MermaidRenderMissingItem{}}}, nil
		}
		return exportSourceFailure(err)
	}
	return s.filterMissingMermaidRefs(projectID, transfer.CollectUniqueMermaidDiagrams(bundle))
}

func (s *projectSession) filterMissingMermaidRefs(projectID string, refs []transfer.MermaidDiagramRef) (*projectResponse, error) {
	if len(refs) == 0 {
		return &projectResponse{status: 200, body: coreapi.MermaidRenderMissingResponse{Items: []coreapi.MermaidRenderMissingItem{}}}, nil
	}
	hashes := make([]string, len(refs))
	for i, ref := range refs {
		hashes[i] = ref.CodeSha256
	}
	cached, err := s.existingMermaidCacheHashes(projectID, hashes)
	if err != nil {
		return nil, err
	}
	items := make([]coreapi.MermaidRenderMissingItem, 0, len(refs))
	for _, ref := range refs {
		if cached[ref.CodeSha256] {
			continue
		}
		code := ref.Code
		items = append(items, coreapi.MermaidRenderMissingItem{
			CodeSha256: ref.CodeSha256,
			Code:       &code,
		})
		if len(items) >= 500 {
			break
		}
	}
	return &projectResponse{status: 200, body: coreapi.MermaidRenderMissingResponse{Items: items}}, nil
}

func (s *projectSession) existingMermaidCacheHashes(projectID string, hashes []string) (map[string]bool, error) {
	found := make(map[string]bool, len(hashes))
	if len(hashes) == 0 {
		return found, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT code_sha256 FROM mermaid_render_cache WHERE project_id=$1 AND code_sha256 = ANY($2)`, projectID, hashes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var h string
		if err := rows.Scan(&h); err != nil {
			return nil, err
		}
		found[h] = true
	}
	return found, rows.Err()
}

type validatedMermaidCacheItem struct {
	sha      string
	raw      []byte
	imageSha string
	widthPx  int
	heightPx int
}

func (s *projectSession) putMermaidRenderCache(projectID string) (*projectResponse, error) {
	for key := range s.wire.body {
		if key != "items" {
			return invalid("/" + key), nil
		}
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject := assetEdit(p); reject != nil {
		return reject, nil
	}
	rawItemsField, ok := s.wire.body["items"]
	if !ok {
		return invalid("/items"), nil
	}
	var rawItems []map[string]json.RawMessage
	if json.Unmarshal(rawItemsField, &rawItems) != nil || len(rawItems) == 0 || len(rawItems) > mermaidCacheMaxPut {
		return invalid("/items"), nil
	}

	items := make([]validatedMermaidCacheItem, 0, len(rawItems))
	seen := make(map[string]bool, len(rawItems))
	hashes := make([]string, 0, len(rawItems))
	for i, itemMap := range rawItems {
		ptr := fmt.Sprintf("/items/%d", i)
		for k := range itemMap {
			switch k {
			case "codeSha256", "mediaType", "content":
			default:
				return invalid(ptr + "/" + k), nil
			}
		}
		var codeSha, mediaType, content string
		if raw, ok := itemMap["codeSha256"]; !ok || json.Unmarshal(raw, &codeSha) != nil || !sha256Pattern.MatchString(codeSha) {
			return invalid(ptr + "/codeSha256"), nil
		}
		if raw, ok := itemMap["mediaType"]; !ok || json.Unmarshal(raw, &mediaType) != nil || mediaType != "image/png" {
			return invalid(ptr + "/mediaType"), nil
		}
		if raw, ok := itemMap["content"]; !ok || json.Unmarshal(raw, &content) != nil || len(content) == 0 || len(content) > 11200000 || !base64Pattern.MatchString(content) {
			return invalid(ptr + "/content"), nil
		}
		decoded, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(content))
		if err != nil || len(decoded) == 0 || len(decoded) > maxAssetBytes {
			return invalid(ptr + "/content"), nil
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(decoded))
		if err != nil || cfg.Width <= 0 || cfg.Width > mermaidCacheMaxDim || cfg.Height <= 0 || cfg.Height > mermaidCacheMaxDim {
			return invalid(ptr + "/content"), nil
		}
		if seen[codeSha] {
			continue
		}
		seen[codeSha] = true
		sum := sha256.Sum256(decoded)
		items = append(items, validatedMermaidCacheItem{
			sha:      codeSha,
			raw:      decoded,
			imageSha: hex.EncodeToString(sum[:]),
			widthPx:  cfg.Width,
			heightPx: cfg.Height,
		})
		hashes = append(hashes, codeSha)
	}

	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}

	existing, err := s.existingMermaidCacheHashes(projectID, hashes)
	if err != nil {
		return nil, err
	}

	stored := 0
	skipped := 0
	for _, item := range items {
		if existing[item.sha] {
			skipped++
			continue
		}
		key := s.storage.Key("transfer/mermaid-cache/" + projectID + "/" + item.sha + "-v1.png")
		if err := s.put(key, item.raw, "image/png"); err != nil {
			if errors.Is(err, errStagedObjectsChanged) {
				return nil, err
			}
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		res, err := s.tx.Exec(s.ctx, `INSERT INTO mermaid_render_cache
 (project_id,code_sha256,renderer_version,object_key,media_type,byte_size,width_px,height_px,image_sha256,created_by_user_id)
 VALUES ($1,$2,1,$3,'image/png',$4,$5,$6,$7,$8)
 ON CONFLICT (project_id, code_sha256) DO NOTHING`,
			projectID, item.sha, key, int64(len(item.raw)), item.widthPx, item.heightPx, item.imageSha, s.principal)
		if err != nil {
			// The object was written before this transaction opened; the
			// operation framework removes it once the transaction has failed.
			return nil, err
		}
		if res.RowsAffected() > 0 {
			stored++
			objectKey := key
			s.cleanup = append(s.cleanup, func() {
				// Cleanup runs after the request context is gone, so give the
				// compensating delete its own bounded context and never drop its
				// failure silently.
				cleanupCtx, cancel := context.WithTimeout(context.Background(), mermaidCacheCleanupTimeout)
				defer cancel()
				if err := s.storage.Delete(cleanupCtx, objectKey); err != nil {
					slog.Error("mermaid cache object cleanup failed", "objectKey", objectKey, "error", err)
				}
			})
		} else {
			skipped++
		}
	}

	return &projectResponse{
		status: 200,
		body: coreapi.MermaidRenderCachePutResponse{
			StoredCount:  stored,
			SkippedCount: skipped,
		},
	}, nil
}
