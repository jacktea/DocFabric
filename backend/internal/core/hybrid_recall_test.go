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
