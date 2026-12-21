package search

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
)

// ChunkEmbeddersConfig returns the Meilisearch v1.55 userProvided embedder settings
// for all contracted dimensions (vec_d384..vec_d3072).
func ChunkEmbeddersConfig() map[string]any {
	out := make(map[string]any, len(SupportedChunkDimensions))
	for _, dim := range SupportedChunkDimensions {
		name := fmt.Sprintf("vec_d%d", dim)
		out[name] = map[string]any{
			"source":     "userProvided",
			"dimensions": dim,
		}
	}
	return out
}

// EnsureAdminChunkIndex ensures docfabric_admin_chunks_v1 exists with indexId primaryKey,
// filterable/searchable attributes, and userProvided embedders vec_d384..vec_d3072.
func (m *Meili) EnsureAdminChunkIndex(ctx context.Context) error {
	return m.ensureChunkIndex(ctx, AdminChunkIndexUID, AdminChunkFilterableAttributes, ChunkSearchableAttributes)
}

// EnsureReaderChunkIndex ensures docfabric_reader_chunks_v1 exists with indexId primaryKey,
// filterable/searchable attributes, and userProvided embedders vec_d384..vec_d3072.
func (m *Meili) EnsureReaderChunkIndex(ctx context.Context) error {
	return m.ensureChunkIndex(ctx, ReaderChunkIndexUID, ReaderChunkFilterableAttributes, ChunkSearchableAttributes)
}

func (m *Meili) ensureChunkIndex(ctx context.Context, uid string, filterable, searchable []string) error {
	m.chunkEnsureMu.Lock()
	if m.ensuredChunkIndexes != nil && m.ensuredChunkIndexes[uid] {
		m.chunkEnsureMu.Unlock()
		return nil
	}
	m.chunkEnsureMu.Unlock()

	var created struct {
		UID string `json:"uid"`
	}
	err := m.request(ctx, "create chunk index", http.MethodPost, "/indexes", nil, map[string]any{
		"uid":        uid,
		"primaryKey": "indexId",
	}, &created)
	if err != nil {
		var api *MeiliError
		if !errors.As(err, &api) || api.Code != "index_already_exists" {
			return err
		}
	}

	var filterTask meiliTask
	if err := m.request(ctx, "chunk filterable attributes", http.MethodPut, "/indexes/"+uid+"/settings/filterable-attributes", nil, filterable, &filterTask); err != nil {
		return err
	}
	if err := m.awaitTask(ctx, filterTask); err != nil {
		return err
	}

	var searchTask meiliTask
	if err := m.request(ctx, "chunk searchable attributes", http.MethodPut, "/indexes/"+uid+"/settings/searchable-attributes", nil, searchable, &searchTask); err != nil {
		return err
	}
	if err := m.awaitTask(ctx, searchTask); err != nil {
		return err
	}

	var embedderTask meiliTask
	if err := m.request(ctx, "chunk embedders", http.MethodPatch, "/indexes/"+uid+"/settings/embedders", nil, ChunkEmbeddersConfig(), &embedderTask); err != nil {
		return err
	}
	if err := m.awaitTask(ctx, embedderTask); err != nil {
		return err
	}

	m.chunkEnsureMu.Lock()
	if m.ensuredChunkIndexes == nil {
		m.ensuredChunkIndexes = make(map[string]bool)
	}
	m.ensuredChunkIndexes[uid] = true
	m.chunkEnsureMu.Unlock()
	return nil
}

// prepareMeiliChunkPayloads serializes validated chunk documents for Meilisearch v1.55,
// explicitly setting unused userProvided embedders to null as required when multiple
// dimension-specific embedders share one index.
func prepareMeiliChunkPayloads[T any](chunks []T) ([]map[string]any, error) {
	payload := make([]map[string]any, 0, len(chunks))
	for _, chunk := range chunks {
		encoded, err := json.Marshal(chunk)
		if err != nil {
			return nil, err
		}
		var docMap map[string]any
		if err := json.Unmarshal(encoded, &docMap); err != nil {
			return nil, err
		}
		if rawVec, ok := docMap["_vectors"].(map[string]any); ok {
			vecWithOptOuts := make(map[string]any, len(SupportedChunkDimensions))
			for _, dim := range SupportedChunkDimensions {
				name := fmt.Sprintf("vec_d%d", dim)
				if v, exists := rawVec[name]; exists {
					vecWithOptOuts[name] = v
				} else {
					vecWithOptOuts[name] = nil
				}
			}
			docMap["_vectors"] = vecWithOptOuts
		}
		payload = append(payload, docMap)
	}
	return payload, nil
}

// chunkUploadBatchSize bounds one Meilisearch documents POST. Large projects
// previously serialized thousands of chunks (and their vectors) into one huge
// request body; fixed-size batches keep payloads and memory predictable.
const chunkUploadBatchSize = 200

// AddAdminChunks validates and upserts admin chunks into docfabric_admin_chunks_v1
// in bounded batches.
func (m *Meili) AddAdminChunks(ctx context.Context, chunks []AdminChunkDocument) error {
	if len(chunks) == 0 {
		return nil
	}
	for _, chunk := range chunks {
		verdict, issues, err := ValidateAdminChunkDocument(chunk)
		if err != nil {
			return fmt.Errorf("admin chunk %s: encode: %w", chunk.ChunkKey, err)
		}
		if verdict != VerdictValid {
			return fmt.Errorf("admin chunk %s: %s", chunk.ChunkKey, describeIssues(issues))
		}
	}
	for start := 0; start < len(chunks); start += chunkUploadBatchSize {
		end := min(start+chunkUploadBatchSize, len(chunks))
		payload, err := prepareMeiliChunkPayloads(chunks[start:end])
		if err != nil {
			return fmt.Errorf("admin chunks payload: %w", err)
		}
		var task meiliTask
		if err := m.request(ctx, "add admin chunks", http.MethodPost, "/indexes/"+AdminChunkIndexUID+"/documents", nil, payload, &task); err != nil {
			return err
		}
		if err := m.awaitTask(ctx, task); err != nil {
			return err
		}
	}
	return nil
}

// AddReaderChunks validates and upserts reader chunks into docfabric_reader_chunks_v1
// in bounded batches.
func (m *Meili) AddReaderChunks(ctx context.Context, chunks []ReaderChunkDocument) error {
	if len(chunks) == 0 {
		return nil
	}
	for _, chunk := range chunks {
		verdict, issues, err := ValidateReaderChunkDocument(chunk)
		if err != nil {
			return fmt.Errorf("reader chunk %s: encode: %w", chunk.ChunkKey, err)
		}
		if verdict != VerdictValid {
			return fmt.Errorf("reader chunk %s: %s", chunk.ChunkKey, describeIssues(issues))
		}
	}
	for start := 0; start < len(chunks); start += chunkUploadBatchSize {
		end := min(start+chunkUploadBatchSize, len(chunks))
		payload, err := prepareMeiliChunkPayloads(chunks[start:end])
		if err != nil {
			return fmt.Errorf("reader chunks payload: %w", err)
		}
		var task meiliTask
		if err := m.request(ctx, "add reader chunks", http.MethodPost, "/indexes/"+ReaderChunkIndexUID+"/documents", nil, payload, &task); err != nil {
			return err
		}
		if err := m.awaitTask(ctx, task); err != nil {
			return err
		}
	}
	return nil
}

// DeleteAdminChunks removes many admin chunk primary keys in bounded batches.
func (m *Meili) DeleteAdminChunks(ctx context.Context, indexIDs []string) error {
	if len(indexIDs) == 0 {
		return nil
	}
	return m.deleteDocumentsBatch(ctx, AdminChunkIndexUID, "delete admin chunks", indexIDs)
}

// DeleteReaderChunks removes many reader chunk primary keys in bounded batches.
func (m *Meili) DeleteReaderChunks(ctx context.Context, indexIDs []string) error {
	if len(indexIDs) == 0 {
		return nil
	}
	return m.deleteDocumentsBatch(ctx, ReaderChunkIndexUID, "delete reader chunks", indexIDs)
}

// DeleteAdminChunk deletes one admin chunk by engine primary key (indexId).
func (m *Meili) DeleteAdminChunk(ctx context.Context, indexID string) error {
	var task meiliTask
	if err := m.request(ctx, "delete admin chunk", http.MethodDelete, "/indexes/"+AdminChunkIndexUID+"/documents/"+url.PathEscape(indexID), nil, nil, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

func ignoreIndexNotFound(err error) error {
	var api *MeiliError
	if errors.As(err, &api) && api.Code == "index_not_found" {
		return nil
	}
	return err
}

// DeleteAdminChunkFamily removes every chunk belonging to one entity in a project.
func (m *Meili) DeleteAdminChunkFamily(ctx context.Context, projectID, kind, entityID string) error {
	var task meiliTask
	body := map[string]any{
		"filter": fmt.Sprintf("projectId = %q AND kind = %q AND entityId = %q", projectID, kind, entityID),
	}
	if err := m.request(ctx, "delete admin chunk family", http.MethodPost, "/indexes/"+AdminChunkIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return ignoreIndexNotFound(err)
	}
	return m.awaitTask(ctx, task)
}

// DeleteAdminChunkVariant removes every chunk belonging to one (entity, locale) variant in a project.
func (m *Meili) DeleteAdminChunkVariant(ctx context.Context, projectID, kind, entityID, locale string) error {
	var task meiliTask
	body := map[string]any{
		"filter": fmt.Sprintf("projectId = %q AND kind = %q AND entityId = %q AND locale = %q", projectID, kind, entityID, locale),
	}
	if err := m.request(ctx, "delete admin chunk variant", http.MethodPost, "/indexes/"+AdminChunkIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return ignoreIndexNotFound(err)
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderChunk deletes one reader chunk by engine primary key (indexId).
func (m *Meili) DeleteReaderChunk(ctx context.Context, indexID string) error {
	var task meiliTask
	if err := m.request(ctx, "delete reader chunk", http.MethodDelete, "/indexes/"+ReaderChunkIndexUID+"/documents/"+url.PathEscape(indexID), nil, nil, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderChunkSiteFamily removes every reader chunk belonging to a Site.
func (m *Meili) DeleteReaderChunkSiteFamily(ctx context.Context, siteID string) error {
	var task meiliTask
	body := map[string]any{"filter": fmt.Sprintf("siteId = %q", siteID)}
	if err := m.request(ctx, "delete reader chunk site family", http.MethodPost, "/indexes/"+ReaderChunkIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return ignoreIndexNotFound(err)
	}
	return m.awaitTask(ctx, task)
}

// DeleteReaderChunkOtherPublications removes every reader chunk of a Site outside publicationID.
func (m *Meili) DeleteReaderChunkOtherPublications(ctx context.Context, siteID, publicationID string) error {
	var task meiliTask
	body := map[string]any{"filter": fmt.Sprintf("siteId = %q AND publicationId != %q", siteID, publicationID)}
	if err := m.request(ctx, "delete reader chunk other publications", http.MethodPost, "/indexes/"+ReaderChunkIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return err
	}
	return m.awaitTask(ctx, task)
}

// ChunkIndexEntry represents one chunk key entry read back for reconciliation.
type ChunkIndexEntry struct {
	ChunkKey string `json:"chunkKey"`
	IndexID  string `json:"indexId"`
}

func (m *Meili) listChunkKeysByFilter(ctx context.Context, indexUID, filter string, ignoreMissingIndex bool) (map[string]string, error) {
	keys := map[string]string{}
	offset := 0
	for {
		var page struct {
			Results []ChunkIndexEntry `json:"results"`
			Total   int               `json:"total"`
		}
		q := url.Values{
			"filter": {filter},
			"limit":  {fmt.Sprintf("%d", meiliDocumentClause)},
			"offset": {fmt.Sprintf("%d", offset)},
			"fields": {"chunkKey,indexId"},
		}
		err := m.request(ctx, "list chunk keys", http.MethodGet, "/indexes/"+indexUID+"/documents", q, nil, &page)
		if err != nil {
			var api *MeiliError
			if ignoreMissingIndex && errors.As(err, &api) && api.Code == "index_not_found" {
				return keys, nil
			}
			return nil, err
		}
		for _, r := range page.Results {
			keys[r.ChunkKey] = r.IndexID
		}
		offset += len(page.Results)
		if len(page.Results) == 0 || offset >= page.Total {
			return keys, nil
		}
	}
}

// ListAdminChunkProjectKeys returns map[chunkKey]indexId for all admin chunks of one project.
func (m *Meili) ListAdminChunkProjectKeys(ctx context.Context, projectID string, ignoreMissingIndex bool) (map[string]string, error) {
	return m.listChunkKeysByFilter(ctx, AdminChunkIndexUID, fmt.Sprintf("projectId = %q", projectID), ignoreMissingIndex)
}

// ListAdminChunkVariantKeys returns map[chunkKey]indexId for one (project, kind, entity, locale).
func (m *Meili) ListAdminChunkVariantKeys(ctx context.Context, projectID, kind, entityID, locale string) (map[string]string, error) {
	filter := fmt.Sprintf("projectId = %q AND kind = %q AND entityId = %q AND locale = %q", projectID, kind, entityID, locale)
	return m.listChunkKeysByFilter(ctx, AdminChunkIndexUID, filter, true)
}

// ListReaderChunkSiteKeys returns map[chunkKey]indexId for all reader chunks of one Site.
func (m *Meili) ListReaderChunkSiteKeys(ctx context.Context, siteID string, ignoreMissingIndex bool) (map[string]string, error) {
	return m.listChunkKeysByFilter(ctx, ReaderChunkIndexUID, fmt.Sprintf("siteId = %q", siteID), ignoreMissingIndex)
}

// ListAdminChunkIndexedProjectIDs returns every distinct projectId present in
// docfabric_admin_chunks_v1, returning nil when the chunk index does not exist.
func (m *Meili) ListAdminChunkIndexedProjectIDs(ctx context.Context) ([]string, error) {
	return m.listDistinctIndexAttr(ctx, "list admin chunk project ids", AdminChunkIndexUID, "projectId", func(raw json.RawMessage) string {
		var doc struct {
			ProjectID string `json:"projectId"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return ""
		}
		return doc.ProjectID
	})
}

// ListReaderChunkIndexedSiteIDs returns every distinct siteId present in
// docfabric_reader_chunks_v1, returning nil when the chunk index does not exist.
func (m *Meili) ListReaderChunkIndexedSiteIDs(ctx context.Context) ([]string, error) {
	return m.listDistinctIndexAttr(ctx, "list reader chunk site ids", ReaderChunkIndexUID, "siteId", func(raw json.RawMessage) string {
		var doc struct {
			SiteID string `json:"siteId"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return ""
		}
		return doc.SiteID
	})
}

// DeleteAdminChunkProjectFamily deletes all admin chunks belonging to projectID.
func (m *Meili) DeleteAdminChunkProjectFamily(ctx context.Context, projectID string) error {
	var task meiliTask
	body := map[string]any{"filter": fmt.Sprintf("projectId = %q", projectID)}
	if err := m.request(ctx, "delete admin chunk project family", http.MethodPost, "/indexes/"+AdminChunkIndexUID+"/documents/delete", nil, body, &task); err != nil {
		return ignoreIndexNotFound(err)
	}
	return m.awaitTask(ctx, task)
}

// HybridChunkQueryParams configures a hybrid semantic+keyword chunk search request.
type HybridChunkQueryParams struct {
	Q                     string
	Filter                string
	Offset                int
	Limit                 int
	Embedder              string
	Vector                []float32
	SemanticRatio         float64
	Facets                []string
	AttributesToHighlight []string
	AttributesToCrop      []string
	CropLength            int
}

// ChunkFormatted holds highlighted or cropped attributes returned by Meilisearch for chunk hits.
type ChunkFormatted struct {
	Title    string `json:"title,omitempty"`
	BodyText string `json:"bodyText,omitempty"`
}

// HybridChunkHit represents a hit returned from either chunk index.
type HybridChunkHit struct {
	ChunkKey          string          `json:"chunkKey"`
	IndexID           string          `json:"indexId"`
	Kind              string          `json:"kind"`
	ProjectID         string          `json:"projectId,omitempty"`
	SpaceID           *string         `json:"spaceId,omitempty"`
	SiteID            string          `json:"siteId,omitempty"`
	PublicationID     string          `json:"publicationId,omitempty"`
	DocumentID        *string         `json:"documentId,omitempty"`
	FaqID             *string         `json:"faqId,omitempty"`
	APIDefinitionID   *string         `json:"apiDefinitionId,omitempty"`
	EntityID          string          `json:"entityId"`
	Revision          int64           `json:"revision,omitempty"`
	Locale            string          `json:"locale"`
	ActualLocale      string          `json:"actualLocale,omitempty"`
	LocaleFallback    bool            `json:"localeFallback,omitempty"`
	EditorialState    *string         `json:"editorialState,omitempty"`
	Audience          *string         `json:"audience,omitempty"`
	FaqCategoryIDs    []string        `json:"faqCategoryIds,omitempty"`
	FaqCategoryKeys   []string        `json:"faqCategoryKeys,omitempty"`
	Lifecycle         *string         `json:"lifecycle,omitempty"`
	Route             string          `json:"route,omitempty"`
	Title             string          `json:"title"`
	HeadingPath       []string        `json:"headingPath"`
	BodyText          string          `json:"bodyText"`
	StartBlockID      *string         `json:"startBlockId"`
	BlockIDs          []string        `json:"blockIds"`
	ChunkIndex        int             `json:"chunkIndex"`
	EmbeddingModelKey string          `json:"embeddingModelKey"`
	UpdatedAt         string          `json:"updatedAt,omitempty"`
	RankingScore      float64         `json:"_rankingScore,omitempty"`
	Formatted         *ChunkFormatted `json:"_formatted,omitempty"`
}

// HybridChunkSearchResult represents Meilisearch hybrid chunk search output.
type HybridChunkSearchResult struct {
	Hits               []HybridChunkHit          `json:"hits"`
	Query              string                    `json:"query"`
	EstimatedTotalHits int                       `json:"estimatedTotalHits"`
	TotalHits          int                       `json:"totalHits"`
	FacetDistribution  map[string]map[string]int `json:"facetDistribution"`
}

func (m *Meili) searchChunks(ctx context.Context, indexUID string, params HybridChunkQueryParams) (*HybridChunkSearchResult, error) {
	limit := params.Limit
	if limit <= 0 {
		limit = 10
	}
	body := map[string]any{
		"q":                params.Q,
		"offset":           params.Offset,
		"limit":            limit,
		"showRankingScore": true,
	}
	if params.Filter != "" {
		body["filter"] = params.Filter
	}
	if len(params.Facets) > 0 {
		body["facets"] = params.Facets
	}
	if len(params.AttributesToHighlight) > 0 {
		body["attributesToHighlight"] = params.AttributesToHighlight
		body["highlightPreTag"] = "<mark>"
		body["highlightPostTag"] = "</mark>"
	}
	if len(params.AttributesToCrop) > 0 {
		body["attributesToCrop"] = params.AttributesToCrop
		if params.CropLength > 0 {
			body["cropLength"] = params.CropLength
		}
	}
	if params.Embedder != "" && len(params.Vector) > 0 {
		ratio := params.SemanticRatio
		if ratio <= 0 {
			ratio = 0.7
		}
		body["vector"] = params.Vector
		body["hybrid"] = map[string]any{
			"embedder":      params.Embedder,
			"semanticRatio": ratio,
		}
	}
	var res HybridChunkSearchResult
	if err := m.request(ctx, "search chunks", http.MethodPost, "/indexes/"+indexUID+"/search", nil, body, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// SearchAdminChunks queries docfabric_admin_chunks_v1.
func (m *Meili) SearchAdminChunks(ctx context.Context, params HybridChunkQueryParams) (*HybridChunkSearchResult, error) {
	return m.searchChunks(ctx, AdminChunkIndexUID, params)
}

// SearchReaderChunks queries docfabric_reader_chunks_v1.
func (m *Meili) SearchReaderChunks(ctx context.Context, params HybridChunkQueryParams) (*HybridChunkSearchResult, error) {
	return m.searchChunks(ctx, ReaderChunkIndexUID, params)
}

func (m *Meili) hasChunks(ctx context.Context, indexUID, filter string) (bool, error) {
	res, err := m.searchChunks(ctx, indexUID, HybridChunkQueryParams{
		Q:      "",
		Filter: filter,
		Offset: 0,
		Limit:  1,
	})
	if err != nil {
		var api *MeiliError
		if errors.As(err, &api) && api.Code == "index_not_found" {
			return false, nil
		}
		return false, err
	}
	return len(res.Hits) > 0 || res.EstimatedTotalHits > 0 || res.TotalHits > 0, nil
}

// HasAdminChunks reports whether docfabric_admin_chunks_v1 holds at least one chunk
// for the given project and active embeddingModelKey.
func (m *Meili) HasAdminChunks(ctx context.Context, projectID, modelKey string) (bool, error) {
	filter := fmt.Sprintf("projectId = %q", projectID)
	if modelKey != "" {
		filter += fmt.Sprintf(" AND embeddingModelKey = %q", modelKey)
	}
	return m.hasChunks(ctx, AdminChunkIndexUID, filter)
}

// HasReaderChunks reports whether docfabric_reader_chunks_v1 holds at least one chunk
// for the given site, serving publication, and active embeddingModelKey.
func (m *Meili) HasReaderChunks(ctx context.Context, siteID, publicationID, modelKey string) (bool, error) {
	filter := fmt.Sprintf("siteId = %q AND publicationId = %q", siteID, publicationID)
	if modelKey != "" {
		filter += fmt.Sprintf(" AND embeddingModelKey = %q", modelKey)
	}
	return m.hasChunks(ctx, ReaderChunkIndexUID, filter)
}
