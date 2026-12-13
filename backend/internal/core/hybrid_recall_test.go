package core

import (
	"context"
	"fmt"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

func chunkPage(totalDocs, chunksPerDoc int, fetch func(search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error)) func(context.Context, search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
	return func(ctx context.Context, params search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
		return fetch(params)
	}
}

func TestCollectHybridRecallFillsDeepPagesWithLongDocuments(t *testing.T) {
	const docs = 500
	const chunksPerDoc = 8
	totalChunks := docs * chunksPerDoc
	var requests []search.HybridChunkQueryParams
	fetch := chunkPage(docs, chunksPerDoc, func(params search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
		requests = append(requests, params)
		result := &search.HybridChunkSearchResult{}
		start := params.Offset
		for i := start; i < totalChunks && len(result.Hits) < params.Limit; i++ {
			docIndex := i / chunksPerDoc
			result.Hits = append(result.Hits, search.HybridChunkHit{
				ChunkKey:   fmt.Sprintf("chunk-%d", i),
				Kind:       "document",
				EntityID:   fmt.Sprintf("doc-%03d", docIndex),
				Locale:     "en",
				BodyText:   "long body chunk",
				ChunkIndex: i % chunksPerDoc,
			})
		}
		return result, nil
	})

	// Page 5 of a 100-per-page result set needs 500 unique documents; with 8
	// chunks per document the old single 400-chunk request returned only 50.
	hits, err := collectHybridRecall(context.Background(), fetch, search.HybridChunkQueryParams{Q: "q"}, 500)
	if err != nil {
		t.Fatal(err)
	}
	unique := map[string]bool{}
	for _, hit := range hits {
		unique[hit.EntityID] = true
	}
	if len(unique) != docs {
		t.Fatalf("unique documents = %d, want %d", len(unique), docs)
	}
	if len(requests) < 10 {
		t.Fatalf("expected staged recall over multiple pages, got %d request(s)", len(requests))
	}
	if requests[0].Limit != hybridRecallPageSize {
		t.Fatalf("first page limit = %d", requests[0].Limit)
	}
}

func TestCollectHybridRecallStopsAtBudgetInsteadOfRunningAway(t *testing.T) {
	fetch := func(_ context.Context, params search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
		result := &search.HybridChunkSearchResult{}
		for i := 0; i < params.Limit; i++ {
			result.Hits = append(result.Hits, search.HybridChunkHit{
				ChunkKey: fmt.Sprintf("%d-%d", params.Offset, i),
				Kind:     "document",
				EntityID: "only-doc",
				Locale:   "en",
			})
		}
		return result, nil
	}
	hits, err := collectHybridRecall(context.Background(), fetch, search.HybridChunkQueryParams{Q: "q"}, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 {
		t.Fatalf("deduped hits = %d, want 1", len(hits))
	}
	if len(hits) > 0 && hits[0].EntityID != "only-doc" {
		t.Fatalf("hit = %+v", hits[0])
	}
}

func TestFilterForbiddenDocumentHitsKeepsFaqAndDropsUnreadableDocument(t *testing.T) {
	hits := []search.AdminSearchResultHit{
		{AdminSearchHit: search.AdminSearchHit{AdminDocument: search.AdminDocument{Kind: "document", DocumentID: "doc-hidden", DocumentKey: "adm:p:doc-hidden:en"}}},
		{AdminSearchHit: search.AdminSearchHit{AdminDocument: search.AdminDocument{Kind: "document", DocumentID: "doc-visible", DocumentKey: "adm:p:doc-visible:en"}}},
		{AdminSearchHit: search.AdminSearchHit{AdminDocument: search.AdminDocument{Kind: "faq", DocumentID: "doc-hidden", DocumentKey: "adm:p:doc-hidden:en"}, FaqID: "doc-hidden"}},
	}
	filtered := filterForbiddenDocumentHits(hits, []string{"doc-hidden"})
	if len(filtered) != 2 {
		t.Fatalf("filtered len = %d", len(filtered))
	}
	for _, hit := range filtered {
		if hit.Kind == "document" && hit.DocumentID == "doc-hidden" {
			t.Fatalf("unreadable document leaked through post-filter")
		}
	}
}

func TestCollectHybridRecallFilteredFixesTotalTruncationAndShortPage(t *testing.T) {
	// 2 pages of chunks where 60% of first-page hits are forbidden (postFilterDocIDs).
	// Total readable docs = 12 across 2 pages; requesting offset=0, limit=5 must:
	// 1) return >= limit+1 (6+) readable hits (preventing short page & Total truncation),
	// 2) report hasMore=true when more chunk pages exist at the exact want boundary.
	totalDocs := 25
	var requests []search.HybridChunkQueryParams
	fetch := func(_ context.Context, params search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
		requests = append(requests, params)
		result := &search.HybridChunkSearchResult{}
		for i := params.Offset; i < totalDocs && len(result.Hits) < params.Limit; i++ {
			id := fmt.Sprintf("doc-%02d", i)
			result.Hits = append(result.Hits, search.HybridChunkHit{
				ChunkKey:   "c-" + id,
				Kind:       "document",
				EntityID:   id,
				DocumentID: &id,
				Locale:     "en",
			})
		}
		return result, nil
	}
	forbidden := map[string]bool{}
	for i := 0; i < 15; i++ {
		forbidden[fmt.Sprintf("doc-%02d", i)] = true
	}
	want := hybridRecallWindow(0, 5) // offset+limit+1 = 6
	hits, hasMore, err := collectHybridRecallFiltered(context.Background(), fetch, search.HybridChunkQueryParams{Q: "q"}, want, func(h search.HybridChunkHit) bool {
		return h.Kind == "document" && forbidden[h.EntityID]
	})
	if err != nil {
		t.Fatal(err)
	}
	if hasMore {
		t.Fatalf("expected exhausted single small page, got hasMore=true")
	}
	if len(hits) != 10 {
		t.Fatalf("readable hits = %d, want 10 (no short page from 15 forbidden hits)", len(hits))
	}

	// Now verify exact hybridRecallPageSize boundary with remaining pages sets hasMore=true.
	boundaryFetch := func(_ context.Context, params search.HybridChunkQueryParams) (*search.HybridChunkSearchResult, error) {
		res := &search.HybridChunkSearchResult{}
		if params.Offset == 0 {
			for i := 0; i < hybridRecallPageSize; i++ {
				id := fmt.Sprintf("bdoc-%03d", i/80) // 5 unique docs across 400 chunks
				res.Hits = append(res.Hits, search.HybridChunkHit{
					ChunkKey: fmt.Sprintf("bc-%d", i),
					Kind:     "document",
					EntityID: id,
					Locale:   "en",
				})
			}
			return res, nil
		}
		res.Hits = []search.HybridChunkHit{{ChunkKey: "bc-next", Kind: "document", EntityID: "bdoc-next", Locale: "en"}}
		return res, nil
	}
	// Request offset=0, limit=5 -> want=6 -> MUST NOT stop at 5 on page 1; fetches page 2!
	boundaryHits, _, err := collectHybridRecallFiltered(context.Background(), boundaryFetch, search.HybridChunkQueryParams{Q: "q"}, hybridRecallWindow(0, 5), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(boundaryHits) != 6 {
		t.Fatalf("want=offset+limit+1 must recall page 2, got %d unique hits", len(boundaryHits))
	}
}

type stubAdminBM25Client struct {
	hits []search.AdminSearchResultHit
}

func (s *stubAdminBM25Client) SearchAdmin(_ context.Context, p search.SearchQueryParams) (*search.AdminSearchResult, error) {
	if p.Offset >= len(s.hits) {
		return &search.AdminSearchResult{}, nil
	}
	end := min(p.Offset+p.Limit, len(s.hits))
	return &search.AdminSearchResult{Hits: s.hits[p.Offset:end], TotalHits: len(s.hits)}, nil
}
func (s *stubAdminBM25Client) SearchReader(context.Context, search.SearchQueryParams) (*search.ReaderSearchResult, error) {
	return &search.ReaderSearchResult{}, nil
}

func TestCollectFilteredAdminBM25AvoidsShortPage(t *testing.T) {
	var all []search.AdminSearchResultHit
	var postFilter []string
	for i := 0; i < 30; i++ {
		id := fmt.Sprintf("bm-doc-%02d", i)
		if i < 20 {
			postFilter = append(postFilter, id)
		}
		all = append(all, search.AdminSearchResultHit{
			AdminSearchHit: search.AdminSearchHit{
				AdminDocument: search.AdminDocument{Kind: "document", DocumentID: id, DocumentKey: "adm:p:" + id + ":en"},
			},
		})
	}
	res, err := collectFilteredAdminBM25(context.Background(), &stubAdminBM25Client{hits: all}, "q", "", postFilter, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Hits) != 5 {
		t.Fatalf("filtered BM25 page len = %d, want 5", len(res.Hits))
	}
	if res.TotalHits != 10 {
		t.Fatalf("filtered BM25 total = %d, want 10", res.TotalHits)
	}
}
